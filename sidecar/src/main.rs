// Config and error types are consumed by later tasks.
#![allow(dead_code)]

mod config;
mod db;
mod error;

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
    match cli.command {
        Command::Version => {
            println!("shoes-admin {}", env!("CARGO_PKG_VERSION"));
            ExitCode::SUCCESS
        }
        Command::Init(_) | Command::Serve | Command::ResetPassword => {
            eprintln!("not implemented yet");
            ExitCode::from(2)
        }
    }
}
