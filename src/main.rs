mod adapters;
mod config;
mod core;
mod runtime;

use adapters::{is_valid_host, parse_host_payload, serialize_canonical, serialize_host_decision};
use clap::{Parser, Subcommand};
use config::paths::{home_dir, resolve_cache_dir, resolve_state_dir};
use config::presets::ALL_PRESETS;
use config::schema::{diagnose, load_effective_config, HarrietConfig, HarrietMode, LogLevel};
use core::facts::collect_facts;
use core::ledger::{compile_open_state, prune_ledger, read_all_rows, summarize_ledger};
use core::lint::lint_rules;
use core::policy::{evaluate_rules, explain_rule};
use core::rule_test::{load_test_suite, run_test_suite};
use harriet::installer::{install_host_hooks, uninstall_host_hooks};
use owo_colors::OwoColorize;
use runtime::host_runtime::process_event;
use std::fs;
use std::io::{self, IsTerminal, Read};
use std::path::PathBuf;

#[derive(Parser)]
#[command(
    name = "harriet",
    version,
    about = "Deterministic policy guardrails and stateful verification hooks for coding agents"
)]
struct Cli {
    #[command(subcommand)]
    command: Option<Commands>,
}

#[derive(Subcommand)]
enum Commands {
    /// Initialize .harriet.yaml/.harriet.json and show host integration guide
    Init {
        #[arg(long, default_value = "codex")]
        host: String,
        #[arg(long, default_value = "safety,verification")]
        presets: String,
        #[arg(long, default_value = "yaml")]
        format: String,
        #[arg(long)]
        dir: Option<PathBuf>,
        #[arg(long)]
        force: bool,
    },
    /// Handle a host hook event from stdin (always fails open with `{}` exit 0)
    On {
        event: String,
        #[arg(long, default_value = "codex")]
        host: String,
    },
    /// Evaluate a tool call or prompt deterministically and output canonical JSON
    Eval {
        #[arg(long)]
        tool: Option<String>,
        #[arg(long)]
        args: Option<String>,
        #[arg(long, default_value = "prompt")]
        event: String,
        #[arg(long)]
        prompt: Option<String>,
        #[arg(long, default_value = "codex")]
        host: String,
        #[arg(long, default_value = "eval")]
        session: String,
        #[arg(long)]
        bypass_permissions: bool,
        #[arg(long)]
        explain: bool,
    },
    /// Explain how a specific rule evaluates against current/given facts
    Explain {
        rule_id: String,
        #[arg(long)]
        tool: Option<String>,
        #[arg(long)]
        args: Option<String>,
        #[arg(long, default_value = "PreToolUse")]
        event: String,
        #[arg(long)]
        prompt: Option<String>,
    },
    /// Run declarative policy rule test cases from YAML/JSON
    Test {
        #[arg(default_value = ".harriet-tests.yaml")]
        file: PathBuf,
    },
    /// Safely install Harriet hooks into a coding agent host config
    Install {
        #[arg(long, default_value = "codex")]
        host: String,
        #[arg(long)]
        target: Option<PathBuf>,
        /// Overwrite an existing non-Harriet shim
        #[arg(long)]
        force: bool,
    },
    /// Safely remove Harriet hooks from a coding agent host config
    Uninstall {
        #[arg(long, default_value = "codex")]
        host: String,
        #[arg(long)]
        target: Option<PathBuf>,
    },
    /// Run diagnostics on config, rules, ledger, and cache directories
    Doctor,
    /// List effective policy rules
    Rules,
    /// Lint loaded policy rules
    Lint,
    /// Show recent ledger events (with optional filters, JSON output, or pruning)
    Log {
        #[arg(default_value_t = 15)]
        limit: usize,
        #[arg(long)]
        session: Option<String>,
        #[arg(long)]
        host: Option<String>,
        #[arg(long)]
        band: Option<String>,
        #[arg(long)]
        json: bool,
        #[arg(long)]
        prune: Option<u64>,
    },
    /// Show ledger open state and active mode
    Status {
        #[arg(long, default_value = "default")]
        session: String,
    },
    /// Show aggregated ledger statistics
    Stats,
    /// Show Harriet version and active mode
    Version,
}

fn host_integration_hint(host: &str) -> &'static str {
    match host.to_ascii_lowercase().as_str() {
        "claude-code" => "Add hooks in .claude/settings.json using: `harriet on --host claude-code <SessionStart|UserPromptSubmit|PreToolUse|PostToolUse|Stop>`",
        "codex" => "Register hooks in ~/.codex/hooks.json calling `harriet on --host codex <event>`",
        "antigravity" => "Register hooks calling `harriet on --host antigravity <SessionStart|UserPromptSubmit|PreToolUse|PostToolUse|Stop>`",
        "opencode" => "Add thin TypeScript plugin calling `harriet on --host opencode <event>` (see docs/examples/opencode-plugin.ts)",
        "pi" => "Add thin TypeScript extension calling `harriet on --host pi <event>` (see docs/examples/pi-extension.ts)",
        _ => "Invoke `harriet on --host <host> <event>` with JSON on stdin",
    }
}

fn read_stdin_if_piped() -> String {
    if io::stdin().is_terminal() {
        return String::new();
    }
    let mut buf = String::new();
    let _ = io::stdin().read_to_string(&mut buf);
    buf
}

fn main() {
    let cli = Cli::parse();
    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let home = home_dir();

    let Some(cmd) = cli.command else {
        println!(
            "{} {} — {}",
            "harriet".cyan().bold(),
            format!("v{}", env!("CARGO_PKG_VERSION")).dimmed(),
            "Deterministic policy guardrails for coding agents".bright_white()
        );
        println!("Run `harriet --help`, `harriet doctor`, `harriet rules`, or `harriet init`.");
        return;
    };

    match cmd {
        Commands::Version => {
            let loaded = load_effective_config(&cwd, &home).unwrap_or_else(|e| {
                diagnose!(LogLevel::Error, "{}", e.red());
                std::process::exit(1);
            });
            let mode = if loaded.config.mode == HarrietMode::Observe {
                "observe"
            } else {
                "enforce"
            };
            println!(
                "{} {}  {}",
                "harriet".cyan().bold(),
                format!("v{}", env!("CARGO_PKG_VERSION")).dimmed(),
                format!("mode:{}", mode).green()
            );
        }
        Commands::Init {
            host,
            presets,
            format,
            dir,
            force,
        } => {
            if !is_valid_host(&host) {
                diagnose!(
                    LogLevel::Error,
                    "Unknown host `{}`. Valid: codex, claude-code, antigravity, opencode, pi",
                    host
                );
                std::process::exit(1);
            }
            let target_dir = dir.unwrap_or_else(|| cwd.clone());
            let ext_list: Vec<String> = presets
                .split(',')
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect();
            for p in &ext_list {
                if !ALL_PRESETS.contains(&p.as_str()) {
                    diagnose!(
                        LogLevel::Error,
                        "Unknown preset `{}`. Valid: {}",
                        p,
                        ALL_PRESETS.join(", ")
                    );
                    std::process::exit(1);
                }
            }
            let cfg = HarrietConfig {
                extends: ext_list,
                ..Default::default()
            };
            let is_json = format.eq_ignore_ascii_case("json");
            let filename = if is_json {
                ".harriet.json"
            } else {
                ".harriet.yaml"
            };
            let out_path = target_dir.join(filename);
            if out_path.exists() && !force {
                diagnose!(
                    LogLevel::Error,
                    "{} already exists (use --force to overwrite).",
                    out_path.display()
                );
                std::process::exit(1);
            }
            let rendered = if is_json {
                serde_json::to_string_pretty(&cfg).unwrap()
            } else {
                serde_yaml::to_string(&cfg).unwrap()
            };
            fs::create_dir_all(&target_dir).unwrap();
            fs::write(&out_path, rendered).unwrap();
            println!("{} Created {}", "✓".green().bold(), out_path.display());
            println!("  Next ({}): {}", host.cyan(), host_integration_hint(&host));
        }
        // Invariant: `harriet on` ALWAYS fails open (`{}` exit 0 on stdout) while surfacing diagnostics on stderr.
        Commands::On { event, host } => {
            let raw = read_stdin_if_piped();
            if !is_valid_host(&host) {
                diagnose!(LogLevel::Error, "unknown host `{}` (failing open)", host);
                println!("{{}}");
                return;
            }
            let ev = parse_host_payload(&host, &event, &raw);
            match process_event(&cwd, &home, &ev) {
                Ok(decision) => {
                    let out = serialize_host_decision(&host, &event, &decision);
                    println!("{}", out);
                }
                Err(e) => {
                    diagnose!(LogLevel::Error, "{} (failing open)", e);
                    println!("{{}}");
                }
            }
        }
        Commands::Eval {
            tool,
            args,
            event,
            prompt,
            host,
            session,
            bypass_permissions,
            explain,
        } => {
            let loaded = match load_effective_config(&cwd, &home) {
                Ok(l) => l,
                Err(e) => {
                    diagnose!(LogLevel::Error, "eval config error: {}", e);
                    std::process::exit(1);
                }
            };
            let state_dir = resolve_state_dir(loaded.config.storage.state_dir.as_deref(), &home);
            let cache_dir = resolve_cache_dir(loaded.config.storage.cache_dir.as_deref(), &home);
            let rows = read_all_rows(&state_dir);
            let kind = if tool.is_some() { "tool" } else { "prompt" };
            let eff_event = if tool.is_some() {
                "PreToolUse"
            } else {
                event.as_str()
            };
            let facts = collect_facts(
                &cwd,
                &loaded.config,
                eff_event,
                &host,
                &session,
                tool.as_deref(),
                args.as_deref(),
                prompt.as_deref().unwrap_or(""),
                &rows,
                Some(&cache_dir),
            );
            let decision = evaluate_rules(
                &loaded.effective_rules,
                &facts,
                &rows,
                loaded.config.mode,
                bypass_permissions,
                &loaded.config.limits,
            );
            if explain {
                for r in &loaded.effective_rules {
                    println!("{} ({:?}):", r.id.cyan().bold(), r.then.action);
                    for line in explain_rule(r, &facts) {
                        println!("  {}", line);
                    }
                }
                println!("\nDecision:");
            }
            println!("{}", serialize_canonical(kind, &decision));
        }
        Commands::Explain {
            rule_id,
            tool,
            args,
            event,
            prompt,
        } => {
            let loaded = load_effective_config(&cwd, &home).unwrap_or_else(|e| {
                diagnose!(LogLevel::Error, "{}", e.red());
                std::process::exit(1);
            });
            let Some(rule) = loaded.effective_rules.iter().find(|r| r.id == rule_id) else {
                diagnose!(LogLevel::Error, "Rule `{}` not found.", rule_id);
                std::process::exit(1);
            };
            let state_dir = resolve_state_dir(loaded.config.storage.state_dir.as_deref(), &home);
            let cache_dir = resolve_cache_dir(loaded.config.storage.cache_dir.as_deref(), &home);
            let rows = read_all_rows(&state_dir);
            let facts = collect_facts(
                &cwd,
                &loaded.config,
                &event,
                "explain",
                "explain",
                tool.as_deref(),
                args.as_deref(),
                prompt.as_deref().unwrap_or(""),
                &rows,
                Some(&cache_dir),
            );
            println!("{} ({:?}):", rule.id.cyan().bold(), rule.then.action);
            for line in explain_rule(rule, &facts) {
                println!("  {}", line);
            }
        }
        Commands::Test { file } => {
            let loaded = load_effective_config(&cwd, &home).unwrap_or_else(|e| {
                diagnose!(LogLevel::Error, "{}", e.red());
                std::process::exit(1);
            });
            let suite = load_test_suite(&file).unwrap_or_else(|e| {
                diagnose!(LogLevel::Error, "{}", e.red());
                std::process::exit(1);
            });
            let outcomes = run_test_suite(&loaded, &suite);
            let mut failed = 0usize;
            for o in &outcomes {
                if o.passed {
                    println!(
                        "  {} {} ({})",
                        "✓".green().bold(),
                        o.name,
                        o.detail.dimmed()
                    );
                } else {
                    failed += 1;
                    println!("  {} {} — {}", "✗".red().bold(), o.name, o.detail.red());
                }
            }
            println!(
                "\nRule tests: {} passed, {} failed",
                outcomes.len() - failed,
                failed
            );
            if failed > 0 {
                std::process::exit(1);
            }
        }
        Commands::Install {
            host,
            target,
            force,
        } => match install_host_hooks(&host, &cwd, &home, target.as_deref(), force) {
            Ok(path) => println!(
                "{} Installed Harriet hooks for {} at {}",
                "✓".green().bold(),
                host.cyan(),
                path.display()
            ),
            Err(e) => {
                diagnose!(LogLevel::Error, "{}", e.red());
                std::process::exit(1);
            }
        },
        Commands::Uninstall { host, target } => {
            match uninstall_host_hooks(&host, &cwd, &home, target.as_deref()) {
                Ok(path) => println!(
                    "{} Uninstalled Harriet hooks for {} from {}",
                    "✓".green().bold(),
                    host.cyan(),
                    path.display()
                ),
                Err(e) => {
                    diagnose!(LogLevel::Error, "{}", e.red());
                    std::process::exit(1);
                }
            }
        }
        Commands::Doctor => match load_effective_config(&cwd, &home) {
            Ok(l) => {
                println!("{} v{}", "harriet".cyan().bold(), env!("CARGO_PKG_VERSION"));
                let state_dir = resolve_state_dir(l.config.storage.state_dir.as_deref(), &home);
                let cache_dir = resolve_cache_dir(l.config.storage.cache_dir.as_deref(), &home);
                let issues = lint_rules(&l.effective_rules);
                println!("  mode:       {:?}", l.config.mode);
                println!(
                    "  configs:    {}",
                    if l.sources.is_empty() {
                        "defaults only".dimmed().to_string()
                    } else {
                        l.sources
                            .iter()
                            .map(|p| p.display().to_string())
                            .collect::<Vec<_>>()
                            .join(", ")
                    }
                );
                println!(
                    "  rules:      {} active ({} lint issues)",
                    l.effective_rules.len(),
                    issues.len()
                );
                println!("  stateDir:   {}", state_dir.display());
                println!("  cacheDir:   {}", cache_dir.display());
                for w in &l.warnings {
                    println!("  {} warning: {}", "!".yellow().bold(), w);
                }
            }
            Err(e) => {
                diagnose!(
                    LogLevel::Error,
                    "  {} config error: {}",
                    "✗".red().bold(),
                    e
                );
                std::process::exit(1);
            }
        },
        Commands::Rules => match load_effective_config(&cwd, &home) {
            Ok(l) => {
                for r in &l.effective_rules {
                    let bypass = if r.allow_bypass_permissions == Some(false) {
                        " [no-bypass]".red().to_string()
                    } else {
                        String::new()
                    };
                    println!("  {:<28} {:?}{}", r.id.cyan().bold(), r.then.action, bypass);
                }
            }
            Err(e) => {
                diagnose!(LogLevel::Error, "{}", e.red());
                std::process::exit(1);
            }
        },
        Commands::Lint => match load_effective_config(&cwd, &home) {
            Ok(l) => {
                let issues = lint_rules(&l.effective_rules);
                if issues.is_empty() {
                    println!(
                        "{} All {} rules passed lint.",
                        "✓".green().bold(),
                        l.effective_rules.len()
                    );
                } else {
                    for i in &issues {
                        diagnose!(
                            LogLevel::Warn,
                            "[{}] {}: {}",
                            i.severity,
                            i.rule_id,
                            i.message
                        );
                    }
                    std::process::exit(1);
                }
            }
            Err(e) => {
                diagnose!(LogLevel::Error, "{}", e.red());
                std::process::exit(1);
            }
        },
        Commands::Log {
            limit,
            session,
            host,
            band,
            json,
            prune,
        } => {
            let loaded = load_effective_config(&cwd, &home).unwrap_or_else(|e| {
                diagnose!(LogLevel::Error, "{}", e.red());
                std::process::exit(1);
            });
            let state_dir = resolve_state_dir(loaded.config.storage.state_dir.as_deref(), &home);
            if let Some(days) = prune {
                match prune_ledger(&state_dir, days) {
                    Ok(n) => println!("Pruned {} ledger files older than {} days.", n, days),
                    Err(e) => {
                        diagnose!(LogLevel::Error, "{}", e.red());
                        std::process::exit(1);
                    }
                }
                return;
            }
            let filtered: Vec<_> = read_all_rows(&state_dir)
                .into_iter()
                .rev()
                .filter(|r| session.as_deref().is_none_or(|s| r.session == s))
                .filter(|r| {
                    host.as_deref()
                        .is_none_or(|h| r.host.eq_ignore_ascii_case(h))
                })
                .filter(|r| {
                    band.as_deref()
                        .is_none_or(|b| r.band.eq_ignore_ascii_case(b))
                })
                .take(limit)
                .collect();
            if json {
                println!(
                    "{}",
                    serde_json::to_string_pretty(&filtered).unwrap_or_default()
                );
                return;
            }
            for r in filtered {
                println!(
                    "{} [{}] {} {} -> {}",
                    r.ts.dimmed(),
                    r.host.magenta(),
                    r.event.cyan(),
                    r.rule_id.as_deref().unwrap_or("-"),
                    r.band.bold()
                );
            }
        }
        Commands::Status { session } => {
            let loaded = load_effective_config(&cwd, &home).unwrap_or_else(|e| {
                diagnose!(LogLevel::Error, "{}", e.red());
                std::process::exit(1);
            });
            let state_dir = resolve_state_dir(loaded.config.storage.state_dir.as_deref(), &home);
            let rows = read_all_rows(&state_dir);
            let open =
                compile_open_state(&rows, &session, loaded.config.limits.open_state_max_chars);
            println!(
                "{} v{}  mode={:?}  events={}",
                "harriet".cyan().bold(),
                env!("CARGO_PKG_VERSION"),
                loaded.config.mode,
                rows.len()
            );
            if !open.is_empty() {
                println!("\nOpen state (session={}):\n{}", session, open);
            }
        }
        Commands::Stats => {
            let loaded = load_effective_config(&cwd, &home).unwrap_or_else(|e| {
                diagnose!(LogLevel::Error, "{}", e.red());
                std::process::exit(1);
            });
            let state_dir = resolve_state_dir(loaded.config.storage.state_dir.as_deref(), &home);
            let rows = read_all_rows(&state_dir);
            let s = summarize_ledger(&rows);
            println!(
                "events={}  blocks={}  nudges={}",
                s.total_events, s.blocks, s.nudges
            );
            for (rule, count) in s.by_rule {
                println!("  {:<28} {}", rule.cyan(), count);
            }
        }
    }
}
