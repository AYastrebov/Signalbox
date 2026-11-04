// Config and error types are consumed by later tasks.
#![allow(dead_code)]

mod accounts;
mod config;
mod db;
mod error;
mod init;
mod supervisor;

use std::net::SocketAddr;
use std::path::PathBuf;
use std::process::ExitCode;

use clap::{Args, Parser, Subcommand};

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
            eprintln!("not implemented yet");
            return Ok(ExitCode::from(2));
        }
    }
    Ok(ExitCode::SUCCESS)
}

fn runtime() -> anyhow::Result<tokio::runtime::Runtime> {
    Ok(tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()?)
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
