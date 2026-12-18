use std::path::PathBuf;
use std::process::ExitCode;

use anyhow::Context;
use clap::{Args, Parser, Subcommand};
use signalbox::http::{self, AppState, Assets};
use signalbox::listen::{LISTEN_ENV, Listen};
use signalbox::supervisor::Supervisor;
use signalbox::usage::Meter;
use signalbox::{accounts, config, db, healthcheck, init, limits};

const DEFAULT_LISTEN: &str = "0.0.0.0:8443";

#[derive(Parser)]
#[command(name = "signalbox", about = "Admin agent for the shoes proxy panel")]
struct Cli {
    /// Directory holding signalbox.toml, admin.db and TLS material.
    #[arg(long, global = true, default_value = "/var/lib/signalbox")]
    data_dir: PathBuf,
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// First-time setup: write config, create the admin account.
    Init(InitArgs),
    /// Run the panel server and supervise shoes. SIGNALBOX_LISTEN, when set,
    /// is used instead of the config's `listen`.
    Serve(ServeArgs),
    /// Ask the running hub whether it answers: exit code 0 or 1.
    Healthcheck,
    /// Generate a new admin password.
    ResetPassword,
    /// Print the version.
    Version,
    /// Run an agent's code for the hub, over stdin and stdout (sandbox.rs).
    #[command(name = signalbox::sandbox::SUBCOMMAND, hide = true)]
    Sandbox,
}

/// What a first start needs to know, for `init` and `serve --init`.
#[derive(Args)]
struct FirstStart {
    #[arg(long, default_value = "/etc/signalbox")]
    config_dir: PathBuf,
    #[arg(long, default_value = "/usr/local/bin/shoes")]
    shoes_bin: PathBuf,
}

#[derive(Args)]
struct ServeArgs {
    /// Set up first, if that hasn't been done, as `init` does. The two
    /// options below are only for that.
    #[arg(long)]
    init: bool,
    #[command(flatten)]
    first: FirstStart,
}

#[derive(Args)]
struct InitArgs {
    #[command(flatten)]
    first: FirstStart,
    /// An address, or unix:/path for a reverse proxy on this machine.
    #[arg(long, default_value = DEFAULT_LISTEN)]
    listen: Listen,
    /// Serve plain HTTP even on a non-loopback address.
    #[arg(long)]
    insecure_http: bool,
}

fn main() -> ExitCode {
    let cli = Cli::parse();
    match run(cli) {
        Ok(code) => code,
        Err(err) => {
            eprintln!("signalbox: {err:#}");
            ExitCode::FAILURE
        }
    }
}

fn run(cli: Cli) -> anyhow::Result<ExitCode> {
    match cli.command {
        Command::Version => {
            println!("signalbox {}", env!("CARGO_PKG_VERSION"));
        }
        Command::Sandbox => signalbox::sandbox::child()?,
        Command::Init(args) => {
            let outcome = runtime()?.block_on(init::run_init(init::InitOptions {
                data_dir: cli.data_dir,
                config_dir: args.first.config_dir,
                shoes_bin: args.first.shoes_bin,
                listen: args.listen,
                insecure_http: args.insecure_http,
            }))?;
            print_init_outcome(&outcome, None);
        }
        Command::ResetPassword => {
            let password = runtime()?.block_on(reset_password(&cli.data_dir))?;
            println!("New password for admin: {password}");
        }
        Command::Serve(args) => {
            limits::raise_open_files();
            limits::pass_on_low_ports();
            let listen = Listen::from_env()?;
            runtime()?.block_on(async {
                if args.init && !config::AdminConfig::path_in(&cli.data_dir).exists() {
                    set_up(&cli.data_dir, args.first, listen.as_ref()).await?;
                }
                serve(&cli.data_dir, listen).await
            })?;
        }
        Command::Healthcheck => {
            let mut config = load(&cli.data_dir)?;
            if let Some(listen) = Listen::from_env()? {
                config.listen = listen;
            }
            runtime()?.block_on(healthcheck::run(&config))?;
        }
    }
    Ok(ExitCode::SUCCESS)
}

fn runtime() -> anyhow::Result<tokio::runtime::Runtime> {
    Ok(tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()?)
}

/// How long the last reading of users' traffic may take.
const LAST_READING: std::time::Duration = std::time::Duration::from_secs(2);

/// The config of a hub that was set up.
fn load(data_dir: &std::path::Path) -> anyhow::Result<config::AdminConfig> {
    let config_path = config::AdminConfig::path_in(data_dir);
    anyhow::ensure!(
        config_path.exists(),
        "not initialized ({} not found); run `signalbox init` first",
        config_path.display()
    );
    config::AdminConfig::load(&config_path)
}

/// The first start of `serve --init`. The config keeps the default address
/// whatever SIGNALBOX_LISTEN says, so the panel still has one (and its
/// certificate) once the variable goes.
async fn set_up(
    data_dir: &std::path::Path,
    first: FirstStart,
    listen: Option<&Listen>,
) -> anyhow::Result<()> {
    let outcome = init::run_init(init::InitOptions {
        data_dir: data_dir.into(),
        config_dir: first.config_dir,
        shoes_bin: first.shoes_bin,
        listen: DEFAULT_LISTEN.parse()?,
        insecure_http: false,
    })
    .await?;
    print_init_outcome(&outcome, listen);
    Ok(())
}

async fn serve(data_dir: &std::path::Path, listen: Option<Listen>) -> anyhow::Result<()> {
    let mut config = load(data_dir)?;
    if let Some(listen) = listen {
        println!("signalbox: listening on {listen}, as {LISTEN_ENV} says");
        config.listen = listen;
    }
    // Absolute, resolved dirs: shoes gets them as arguments, and the panel
    // shows them (`/status`) as the base of relative paths.
    for dir in [&mut config.config_dir, &mut config.data_dir] {
        *dir =
            std::fs::canonicalize(&*dir).with_context(|| format!("resolving {}", dir.display()))?;
    }
    let db = db::Db::open(&data_dir.join("admin.db"))?;
    let assets = match &config.ui_dir {
        Some(dir) => Assets::Dir(dir.clone()),
        None => Assets::Embedded,
    };
    // Debug builds read the panel from disk and may run without a frontend;
    // release builds embed it, so an empty embed is a broken build.
    if !cfg!(debug_assertions) && !assets.has_index() {
        match &assets {
            Assets::Embedded => anyhow::bail!(
                "this build has no embedded panel (frontend/dist was missing at build time); set ui_dir or rebuild"
            ),
            Assets::Dir(dir) => {
                anyhow::bail!("ui_dir {} has no index.html", dir.display())
            }
        }
    }
    // Before shoes starts: from here on a SIGTERM/SIGINT waits for `serve`,
    // which then stops shoes, instead of killing the hub and orphaning it.
    let shutdown = http::shutdown_signals()?;
    signalbox::users::reuse_slots(&db).await?;
    let log_level = signalbox::settings::log_level(&db).await?;
    let supervisor = Supervisor::start(
        config.shoes_bin.clone(),
        vec![
            "--no-reload".into(),
            config.config_dir.join("main.yaml").into_os_string(),
            config.config_dir.join("panel.shoes.yaml").into_os_string(),
        ],
        config.config_dir.clone(),
        log_level,
    );
    let pipeline = match signalbox::panel_config::pipeline::Pipeline::start(
        signalbox::panel_config::pipeline::PipelineDeps {
            db: db.clone(),
            supervisor: supervisor.clone(),
            shoes_bin: config.shoes_bin.clone(),
            config_dir: config.config_dir.clone(),
        },
        signalbox::panel_config::pipeline::PipelineTiming::production(
            std::time::Duration::from_millis(config.apply_batch_window_ms),
        ),
    )
    .await
    {
        Ok(p) => p,
        Err(e) => {
            supervisor.shutdown().await;
            return Err(e);
        }
    };
    tokio::spawn(signalbox::service::users::keep(
        db.clone(),
        pipeline.clone(),
    ));
    let certificates = signalbox::certificates::Certificates::new(config.config_dir.clone());
    tokio::spawn(signalbox::certificates::keep(
        certificates.clone(),
        db.clone(),
        pipeline.clone(),
        config.controller_secret.clone(),
        supervisor.clone(),
    ));
    let state = AppState {
        config: std::sync::Arc::new(config),
        db,
        supervisor: supervisor.clone(),
        pipeline,
        login_limiter: Default::default(),
        token_limiter: Default::default(),
        uncounted: Default::default(),
        certificates,
        http: http::controller_client(),
        session_recheck: http::SESSION_RECHECK,
        generate_timeout: signalbox::generate::GENERATE_TIMEOUT,
        acme: signalbox::acme_terms::AcmeFetch::new(),
        sandbox: signalbox::sandbox::Sandbox::in_this_binary()?,
        instance_id: http::new_instance_id(),
    };
    tokio::spawn(signalbox::cutoff::keep_out(
        state.pipeline.doors(),
        state.controller(),
        Default::default(),
    ));
    tokio::spawn(signalbox::log_level::keep(
        supervisor.clone(),
        state.controller(),
    ));
    let meter = Meter::new(
        state.db.clone(),
        supervisor.clone(),
        state.controller(),
        state.uncounted.clone(),
    );
    let (stop_meter, stopped) = tokio::sync::oneshot::channel();
    let mut meter = tokio::spawn(meter.run(stopped));
    let result = http::serve(state, assets, shutdown).await;
    // A last reading, while shoes still answers.
    drop(stop_meter);
    if tokio::time::timeout(LAST_READING, &mut meter)
        .await
        .is_err()
    {
        meter.abort();
    }
    // Stop shoes whether serving ended by signal or by error.
    supervisor.shutdown().await;
    result
}

async fn reset_password(data_dir: &std::path::Path) -> anyhow::Result<String> {
    load(data_dir)?;
    let db = db::Db::open(&data_dir.join("admin.db"))?;
    let account_id = db
        .call(|conn| {
            conn.query_row(
                "SELECT id FROM accounts WHERE username = 'admin'",
                [],
                |r| r.get::<_, i64>(0),
            )
        })
        .await?;
    let password = accounts::generate_password();
    // Also deletes every session of the account.
    accounts::set_password(&db, account_id, &password).await?;
    accounts::audit(&db, "system", "reset-password", "", accounts::now_secs()).await?;
    Ok(password)
}

/// Tells the operator how to sign in. `listen` is what SIGNALBOX_LISTEN makes
/// of the address, when it's set.
fn print_init_outcome(outcome: &init::InitOutcome, listen: Option<&Listen>) {
    let mut cfg = outcome.config.clone();
    if let Some(listen) = listen {
        cfg.listen = listen.clone();
    }
    println!("signalbox initialized.");
    println!("Panel:    {}{}", origin(&cfg), outcome.panel_url_path);
    println!("Username: admin");
    println!("Password: {}          (shown once)", outcome.admin_password);
    if let Some(fp) = outcome.tls_fingerprint.as_ref().filter(|_| cfg.uses_tls()) {
        println!("TLS SHA-256 fingerprint: {fp}");
    }
}

/// `scheme://host[:port]` of the panel, as far as the hub can tell.
fn origin(cfg: &config::AdminConfig) -> String {
    let addr = match &cfg.listen {
        Listen::Tcp(addr) => addr,
        Listen::Unix(_) => return "https://<your proxy's address>".into(),
    };
    let host = match addr.ip() {
        ip if ip.is_unspecified() => init::hostname().unwrap_or_else(|| "localhost".to_string()),
        std::net::IpAddr::V6(ip) => format!("[{ip}]"),
        ip => ip.to_string(),
    };
    let scheme = if cfg.uses_tls() { "https" } else { "http" };
    format!("{scheme}://{host}:{}", addr.port())
}
