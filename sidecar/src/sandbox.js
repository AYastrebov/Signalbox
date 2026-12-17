// What the sandbox's child runs around an agent's code (sandbox.rs). Called
// with the program, `{ code, spec }` as JSON; `exchange`, which sends the hub
// one line and waits for its answer; and `random`, which answers that many
// bytes from the system's generator. Resolves to the last line: what the
// code returned or threw, and what it logged, as JSON.
(async (input, exchange, random) => {
  "use strict";
  const MAX_LOG = 8000;
  // `new Function` puts two lines of its own before the code.
  const LINES_BEFORE = 2;

  const { code, spec } = JSON.parse(input);

  const show = (v) => {
    if (typeof v === "string") return v;
    if (v instanceof Error) return String(v);
    return JSON.stringify(v) ?? String(v);
  };

  const logs = [];
  let room = MAX_LOG;
  let cut = false;
  const log = (...args) => {
    if (cut) return;
    const line = args.map(show).join(" ");
    if (line.length < room) {
      logs.push(line);
      room -= line.length + 1;
    } else {
      logs.push(`${line.slice(0, room)}… (the log is cut here)`);
      cut = true;
    }
  };
  globalThis.console = { log, info: log, warn: log, error: log, debug: log };

  // Code makes passwords and keys here, with `Math.random` too, whatever it is
  // told; QuickJS's own is seeded with the time.
  const MAX_RANDOM = 65536;
  const INTEGERS = /^(Big)?(Int|Uint)(8|16|32|64)(Clamped)?Array$/;
  const crypto = {
    // As in a browser: an integer typed array of 64 KiB at most, or it
    // throws. Filling part of a larger one would leave the rest as zeros.
    getRandomValues(array) {
      const type = Object.prototype.toString.call(array).slice(8, -1);
      if (!ArrayBuffer.isView(array) || !INTEGERS.test(type)) {
        throw new TypeError(`crypto.getRandomValues takes an integer typed array, not ${type}`);
      }
      if (array.byteLength > MAX_RANDOM) {
        throw new RangeError(
          `crypto.getRandomValues fills at most ${MAX_RANDOM} bytes at once; this array has ${array.byteLength}`,
        );
      }
      const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
      bytes.set(random(bytes.length));
      return array;
    },
    randomUUID() {
      const bytes = random(16);
      bytes[6] = (bytes[6] & 0x0f) | 0x40;
      bytes[8] = (bytes[8] & 0x3f) | 0x80;
      const hex = bytes.map((b) => b.toString(16).padStart(2, "0")).join("");
      return hex.replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");
    },
  };
  globalThis.crypto = crypto;
  Math.random = () => {
    const [high, low] = crypto.getRandomValues(new Uint32Array(2));
    return ((high >>> 5) * 2 ** 26 + (low >>> 6)) / 2 ** 53;
  };

  // Parsed when the code first looks at it.
  let parsed;
  Object.defineProperty(globalThis, "spec", { get: () => (parsed ??= JSON.parse(spec)) });

  // Every name is a method here; the hub says which there are, and which this
  // caller may use.
  const call = async (method, args) => {
    const answer = JSON.parse(exchange(JSON.stringify({ call: method, args: args ?? {} })));
    if (!answer.error) return answer.ok;
    const { message, details } = answer.error;
    throw Object.assign(new Error(message), details === undefined ? {} : { details });
  };
  globalThis.hub = new Proxy({}, {
    get: (_, name) =>
      typeof name === "string" && name !== "then" && name !== "toJSON"
        ? (args) => call(name, args)
        : undefined,
  });

  // An async arrow function, as the tools ask for, or a function's body.
  // Compiled apart from being run, so no code runs twice.
  const compile = (source) => {
    const AsyncFunction = (async () => {}).constructor;
    try {
      return new Function(`return (${source}\n)`);
    } catch (asExpression) {
      try {
        return new AsyncFunction(source);
      } catch (asBody) {
        throw /^(async\b|function\b|\()/.test(source) ? asExpression : asBody;
      }
    }
  };

  try {
    const source = code
      .trim()
      .replace(/^```\w*\n([^]*?)\n?```$/, "$1")
      .replace(/[;\s]+$/, "");
    let result = await compile(source)();
    if (typeof result === "function") result = await result();
    return JSON.stringify({ result, logs });
  } catch (e) {
    const error = { message: show(e) };
    if (e instanceof Error) {
      // The hub's own refusals are plain Errors: their message says it all.
      if (e.name === "Error") error.message = e.message;
      const line = /<input>:(\d+)/.exec(e.stack ?? "");
      if (line) error.line = Math.max(1, line[1] - LINES_BEFORE);
      if (e.details !== undefined) error.details = e.details;
    }
    return JSON.stringify({ error, logs });
  }
})
