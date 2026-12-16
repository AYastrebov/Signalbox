use std::net::SocketAddr;
use std::path::PathBuf;
use std::process::ExitCode;

use anyhow::Context;
use clap::{Args, Parser, Subcommand};
use shoes_admin::http::{self, AppState, Assets};
use shoes_admin::supervisor::Supervisor;
use shoes_admin::usage::Meter;
use shoes_admin::{accounts, config, db, init};

#[derive(Parser)]
#[command(name = "shoes-admin", about = "Admin agent for the shoes proxy panel")]
struct Cli {
    /// Directory holding shoes-admin.toml, admin.db and TLS material.
    #[arg(long, global = true, default_value = "/var/lib/shoes-admin")]
    data_dir: PathBuf,
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// First-time setup: write config, create the admin account.
    Init(InitArgs),
    /// Run the panel server and supervise shoes.
    Serve,
    /// Generate a new admin password.
    ResetPassword,
    /// Print the version.
    Version,
    /// Run an agent's code for the hub, over stdin and stdout (sandbox.rs).
    #[command(name = shoes_admin::sandbox::SUBCOMMAND, hide = true)]
    Sandbox,
}

#[derive(Args)]
struct InitArgs {
    #[arg(long, default_value = "/etc/shoes")]
    config_dir: PathBuf,
    #[arg(long, default_value = "/usr/local/bin/shoes")]
    shoes_bin: PathBuf,
    #[arg(long, default_value = "0.0.0.0:8443")]
    listen: SocketAddr,
    /// Serve plain HTTP even on a non-loopback address.
    #[arg(long)]
    insecure_http: bool,
}

fn main() -> ExitCode {
    let cli = Cli::parse();
    match run(cli) {
        Ok(code) => code,
        Err(err) => {
            eprintln!("shoes-admin: {err:#}");
            ExitCode::FAILURE
        }
    }
}

fn run(cli: Cli) -> anyhow::Result<ExitCode> {
    match cli.command {
        Command::Version => {
            println!("shoes-admin {}", env!("CARGO_PKG_VERSION"));
        }
        Command::Sandbox => shoes_admin::sandbox::child()?,
        Command::Init(args) => {
            let outcome = runtime()?.block_on(init::run_init(init::InitOptions {
                data_dir: cli.data_dir,
                config_dir: args.config_dir,
                shoes_bin: args.shoes_bin,
                listen: args.listen,
                insecure_http: args.insecure_http,
            }))?;
            print_init_outcome(&outcome);
        }
        Command::ResetPassword => {
            let password = runtime()?.block_on(reset_password(&cli.data_dir))?;
            println!("New password for admin: {password}");
        }
        Command::Serve => {
            runtime()?.block_on(serve(&cli.data_dir))?;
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

async fn serve(data_dir: &std::path::Path) -> anyhow::Result<()> {
    let config_path = config::AdminConfig::path_in(data_dir);
    anyhow::ensure!(
        config_path.exists(),
        "not initialized ({} not found); run `shoes-admin init` first",
        config_path.display()
    );
    let mut config = config::AdminConfig::load(&config_path)?;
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
    shoes_admin::users::reuse_slots(&db).await?;
    let log_level = shoes_admin::settings::log_level(&db).await?;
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
    let pipeline = match shoes_admin::panel_config::pipeline::Pipeline::start(
        shoes_admin::panel_config::pipeline::PipelineDeps {
            db: db.clone(),
            supervisor: supervisor.clone(),
            shoes_bin: config.shoes_bin.clone(),
            config_dir: config.config_dir.clone(),
        },
        shoes_admin::panel_config::pipeline::PipelineTiming::production(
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
    tokio::spawn(shoes_admin::service::users::keep(
        db.clone(),
        pipeline.clone(),
    ));
    let certificates = shoes_admin::certificates::Certificates::new(config.config_dir.clone());
    tokio::spawn(shoes_admin::certificates::keep(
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
        generate_timeout: shoes_admin::generate::GENERATE_TIMEOUT,
        acme: shoes_admin::acme_terms::AcmeFetch::new(),
        sandbox: shoes_admin::sandbox::Sandbox::in_this_binary()?,
        instance_id: http::new_instance_id(),
    };
    tokio::spawn(shoes_admin::cutoff::keep_out(
        state.pipeline.doors(),
        state.controller(),
        Default::default(),
    ));
    tokio::spawn(shoes_admin::log_level::keep(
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
    let config_path = config::AdminConfig::path_in(data_dir);
    anyhow::ensure!(
        config_path.exists(),
        "not initialized ({} not found); run `shoes-admin init` first",
        config_path.display()
    );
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

fn print_init_outcome(outcome: &init::InitOutcome) {
    let cfg = &outcome.config;
    let host = if cfg.listen.ip().is_unspecified() {
        init::hostname().unwrap_or_else(|| "localhost".to_string())
    } else {
        match cfg.listen.ip() {
            std::net::IpAddr::V6(ip) => format!("[{ip}]"),
            ip => ip.to_string(),
        }
    };
    let scheme = if cfg.uses_tls() { "https" } else { "http" };
    println!("shoes-admin initialized.");
    println!(
        "Panel:    {scheme}://{host}:{}{}",
        cfg.listen.port(),
        outcome.panel_url_path
    );
    println!("Username: admin");
    println!("Password: {}          (shown once)", outcome.admin_password);
    if let Some(fp) = &outcome.tls_fingerprint {
        println!("TLS SHA-256 fingerprint: {fp}");
    }
}
