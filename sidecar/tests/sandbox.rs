//! The sandbox (spec 34) on its own: what code can do in it, and that nothing
//! it does outlives or outgrows its process.
use std::time::Duration;

use serde_json::{Value, json};
use signalbox::sandbox::{Done, Event, Failure, Refusal, Sandbox};

fn sandbox() -> Sandbox {
    Sandbox::new(env!("CARGO_BIN_EXE_signalbox").into())
}

/// Runs `code` against a hub whose `echo` answers its arguments and whose
/// every other method refuses.
async fn run_in(sandbox: &Sandbox, code: &str) -> Result<Done, Failure> {
    let mut s = sandbox.start(code, r#"{"answer":42}"#).await?;
    loop {
        match s.next().await? {
            Event::Call { method, args } if method == "echo" => s.answer(Ok(args)).await?,
            Event::Call { method, .. } => {
                let refusal = Refusal {
                    message: format!("no {method}"),
                    details: Some(json!({ "why": "a test" })),
                };
                s.answer(Err(refusal)).await?;
            }
            Event::Done(done) => return Ok(done),
        }
    }
}

async fn run(code: &str) -> Done {
    run_in(&sandbox(), code).await.unwrap()
}

async fn result(code: &str) -> Value {
    let done = run(code).await;
    done.result
        .clone()
        .unwrap_or_else(|| panic!("{code}: {done:?}"))
}

#[tokio::test]
async fn code_comes_in_several_forms() {
    for code in [
        "async () => 42",
        "  async () => { return 42 };\n",
        "() => 42",
        "async function go() { return 42 }",
        "```js\nasync () => {\n  return 42\n}\n```",
        "const n = 41; return n + 1",
        "const n = await hub.echo({ n: 42 }); return n.n",
        "hub.echo(42)",
        "async () => 42 // with a comment",
        "async () => spec.answer",
    ] {
        assert_eq!(result(code).await, 42, "{code}");
    }
    assert!(run("async () => { 42 }").await.result.is_none());
    assert_eq!(run("async () => null").await.result, Some(Value::Null));
}

#[tokio::test]
async fn calls_are_answered_or_throw() {
    let code = "async () => Promise.all([1, 2, 3].map(n => hub.echo({ n })))";
    assert_eq!(
        result(code).await,
        json!([{ "n": 1 }, { "n": 2 }, { "n": 3 }])
    );
    assert_eq!(result("async () => hub.echo()").await, json!({}));
    // Text that could end a line or a string.
    let code = r#"async () => (await hub.echo({ t: "a\n\"b\"   й" })).t"#;
    assert_eq!(result(code).await, "a\n\"b\" \u{2028} й");
    let code =
        "async () => { try { await hub.nope() } catch (e) { return [e.message, e.details.why] } }";
    assert_eq!(result(code).await, json!(["no nope", "a test"]));

    let e = run("async () => {\n  await hub.echo();\n  await hub.nope();\n}").await;
    let e = e.error.unwrap();
    assert_eq!(e.message, "no nope");
    assert_eq!(e.line, Some(3));
    assert_eq!(e.details.unwrap()["why"], "a test");
}

#[tokio::test]
async fn errors_say_what_and_where() {
    let e = run("async () => {\n  const a = null;\n  return a.b;\n}")
        .await
        .error
        .unwrap();
    assert_eq!(e.message, "TypeError: cannot read property 'b' of null");
    assert_eq!(e.line, Some(3));
    let e = run("async () => {\n  const = 1;\n}").await.error.unwrap();
    assert!(e.message.starts_with("SyntaxError"), "{e:?}");
    assert_eq!(e.line, Some(2), "{e:?}");
    let e = run("async () => { throw { code: 7 } }")
        .await
        .error
        .unwrap();
    assert_eq!(e.message, r#"{"code":7}"#);
    let e = run("async () => { const a = {}; a.a = a; return a }").await;
    assert!(e.error.unwrap().message.contains("circular"));
    let e = run("async () => new Promise(() => {})")
        .await
        .error
        .unwrap();
    assert!(e.message.contains("never happens"), "{e:?}");
    let e = run("async () => { const f = () => f() + 1; return f() }").await;
    assert!(e.error.unwrap().message.contains("stack"));
}

#[tokio::test]
async fn what_it_logs_comes_back_and_is_cut() {
    let d =
        run("async () => { console.log('a', { b: 1 }, null); console.error(new TypeError('x')) }");
    assert_eq!(d.await.logs, [r#"a {"b":1} null"#, "TypeError: x"]);
    let d = run("async () => { for (;;) { console.log('y'.repeat(999)); if (spec.n = (spec.n ?? 0) + 1, spec.n > 99) return } }").await;
    let length: usize = d.logs.iter().map(String::len).sum();
    assert!(length < 9000, "{length}");
    assert!(d.logs.last().unwrap().contains("cut here"));
    let d = run("async () => { console.log('before'); throw new Error('x') }").await;
    assert_eq!(d.logs, ["before"]);
}

/// Agents make passwords in the code, `Math.random` or not.
#[tokio::test]
async fn random_values_come_from_the_system() {
    let uuid = result("async () => crypto.randomUUID()").await;
    let uuid = uuid.as_str().unwrap().to_owned();
    let dashes: Vec<_> = uuid.match_indices('-').map(|(at, _)| at).collect();
    assert_eq!((uuid.len(), dashes), (36, vec![8, 13, 18, 23]), "{uuid}");
    assert_eq!(uuid.as_bytes()[14], b'4', "{uuid}");
    assert_ne!(uuid, result("async () => crypto.randomUUID()").await);
    let code = "async () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).length";
    assert_eq!(result(code).await, 44);
    // As in a browser: 64 KiB at most, of integers, and never a part left as
    // zeros.
    for code in [
        "async () => { const a = new Uint8Array(65536); crypto.getRandomValues(a); return a.subarray(64512).some(b => b !== 0) }",
        "async () => { const a = new Uint32Array(16384); crypto.getRandomValues(a); return a.subarray(16128).some(n => n !== 0) }",
    ] {
        assert_eq!(result(code).await, true, "{code}");
    }
    for (code, says) in [
        (
            "async () => crypto.getRandomValues(new Uint8Array(65537))",
            "at most 65536 bytes",
        ),
        (
            "async () => crypto.getRandomValues(new Float64Array(4))",
            "an integer typed array",
        ),
        (
            "async () => crypto.getRandomValues([1, 2])",
            "an integer typed array",
        ),
    ] {
        let e = run(code).await.error;
        let e = e.unwrap_or_else(|| panic!("{code} didn't throw"));
        assert!(e.message.contains(says), "{code}: {}", e.message);
    }
    let code = "async () => { const all = Array.from({ length: 2000 }, () => Math.random()); \
                return [all.every(x => x >= 0 && x < 1), new Set(all).size, all.some(x => x > 0.9), all.some(x => x < 0.1)] }";
    assert_eq!(result(code).await, json!([true, 2000, true, true]));
    // Not the engine's own.
    let source = result("async () => String(Math.random)").await;
    assert!(!source.as_str().unwrap().contains("native code"));
}

#[tokio::test]
async fn there_is_no_way_out() {
    let code = "async () => ['fetch', 'XMLHttpRequest', 'WebSocket', 'process', 'require', 'std', 'os', \
                'Deno', 'setTimeout', 'Worker'].filter(n => n in globalThis)";
    assert_eq!(result(code).await, json!([]));
    let e = run("async () => import('/etc/hosts')").await.error.unwrap();
    assert!(!e.message.contains("localhost"), "{e:?}");
}

#[tokio::test]
async fn a_run_that_loops_or_grows_ends_alone() {
    let quick = sandbox().with_code_time(Duration::from_millis(500));
    for code in [
        "async () => { for (;;) {} }",
        "async () => { for (;;) await hub.echo() }",
        "async () => /(a+)+$/.test('a'.repeat(50) + 'b')",
    ] {
        let e = run_in(&quick, code).await.unwrap_err();
        assert!(matches!(e, Failure::TimedOut), "{code}: {e:?}");
    }
    let e = run("async () => { const a = []; for (;;) a.push('x'.repeat(1e6) + a.length) }").await;
    assert!(e.error.unwrap().message.contains("out of memory"));
    let e = run_in(&sandbox(), "async () => 'x'.repeat(5e6)").await;
    assert!(matches!(e, Err(Failure::TooLong)), "{e:?}");
    // The time the hub takes to answer isn't the code's.
    let mut s = quick.start("async () => hub.slow()", "{}").await.unwrap();
    assert!(matches!(s.next().await.unwrap(), Event::Call { .. }));
    tokio::time::sleep(Duration::from_millis(800)).await;
    s.answer(Ok(json!("late"))).await.unwrap();
    let Event::Done(done) = s.next().await.unwrap() else {
        panic!("another call")
    };
    assert_eq!(done.result.unwrap(), "late");
}

/// What the process gave up before it read any code.
#[cfg(target_os = "linux")]
#[test]
fn the_process_is_confined() {
    use std::io::{BufRead, BufReader, Write};
    use std::process::{Command, Stdio};
    let mut child = Command::new(env!("CARGO_BIN_EXE_signalbox"))
        .arg(signalbox::sandbox::SUBCOMMAND)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    writeln!(
        stdin,
        r#"{{"code":"async () => hub.wait()","spec":"{{}}"}}"#
    )
    .unwrap();
    let mut call = String::new();
    let mut stdout = BufReader::new(child.stdout.take().unwrap());
    stdout.read_line(&mut call).unwrap();
    assert_eq!(call, "{\"call\":\"wait\",\"args\":{}}\n");
    let limits = std::fs::read_to_string(format!("/proc/{}/limits", child.id())).unwrap();
    for what in [
        "Max open files",
        "Max processes",
        "Max file size",
        "Max core file size",
    ] {
        let line = limits.lines().find(|l| l.starts_with(what)).unwrap();
        let mut values = line[what.len()..].split_whitespace();
        assert_eq!(
            (values.next(), values.next()),
            (Some("0"), Some("0")),
            "{line}"
        );
    }
    // Without a hub there is no one to run for.
    drop(stdin);
    assert!(!child.wait().unwrap().success());
}
