#[tokio::main]
async fn main() {
    let import = || vec![("import", nomoxcel::import::command())];
    let argv: Vec<String> = std::env::args().skip(1).collect();
    if argv.first().map(String::as_str) != Some("import") {
        std::process::exit(homebrew_server::cli::main(nomoxcel::app, import()).await);
    }
    if let Err(e) = homebrew_server::cli::run(nomoxcel::app, import(), nomoxcel::import::arguments(argv)).await {
        eprintln!("error: {e}");
        std::process::exit(1);
    }
}
