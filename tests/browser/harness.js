// A minimal test runner for the browser modules (the project has no Node.js toolchain).
// Open tests/browser/ on the app's server; the page title ends in PASS or FAIL.

const tests = [];
let suite = "";

export function describe(name, fn) {
    suite = name;
    fn();
    suite = "";
}

export function test(name, fn) {
    tests.push({ name: suite ? `${suite} › ${name}` : name, fn });
}

const show = (v) => {
    try {
        return JSON.stringify(v);
    } catch {
        return String(v);
    }
};

function deepEqual(a, b) {
    if (Object.is(a, b)) return true;
    if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => deepEqual(a[k], b[k]));
}

export const assert = {
    ok(v, msg = "expected a truthy value") {
        if (!v) throw new Error(`${msg}: got ${show(v)}`);
    },
    equal(a, b, msg = "") {
        if (!Object.is(a, b)) throw new Error(`${msg ? `${msg}: ` : ""}expected ${show(b)}, got ${show(a)}`);
    },
    deepEqual(a, b, msg = "") {
        if (!deepEqual(a, b)) throw new Error(`${msg ? `${msg}: ` : ""}expected ${show(b)}, got ${show(a)}`);
    },
    close(a, b, tol = 1e-9, msg = "") {
        if (!(Math.abs(a - b) <= tol)) throw new Error(`${msg ? `${msg}: ` : ""}expected ${b} ± ${tol}, got ${a}`);
    },
    throws(fn, type = Error, msg = "expected an exception") {
        try {
            fn();
        } catch (e) {
            if (!(e instanceof type)) throw new Error(`${msg}: got ${e.name}`);
            return e;
        }
        throw new Error(msg);
    },
    async rejects(promise, type = Error, msg = "expected a rejection") {
        try {
            await promise;
        } catch (e) {
            if (!(e instanceof type)) throw new Error(`${msg}: got ${e.name}: ${e.message}`);
            return e;
        }
        throw new Error(msg);
    },
};

/** Resolves once `fn()` is truthy (polling), or rejects after `timeout` ms. */
export async function until(fn, { timeout = 5000, what = "condition" } = {}) {
    const t0 = performance.now();
    for (;;) {
        const v = await fn();
        if (v) return v;
        if (performance.now() - t0 > timeout) throw new Error(`timed out waiting for ${what}`);
        await new Promise((r) => setTimeout(r, 25));
    }
}

export async function run(out = document.getElementById("results")) {
    const results = [];
    for (const t of tests) {
        const t0 = performance.now();
        try {
            await t.fn();
            results.push({ name: t.name, ok: true, ms: performance.now() - t0 });
        } catch (e) {
            results.push({ name: t.name, ok: false, ms: performance.now() - t0, error: e?.stack ?? String(e) });
            console.error(t.name, e);
        }
    }
    const failed = results.filter((r) => !r.ok);
    const summary = `${results.length - failed.length}/${results.length} passed`;
    document.title = `${failed.length ? "FAIL" : "PASS"} ${summary}`;
    out.innerHTML = `<h1 class="${failed.length ? "fail" : "pass"}">${summary}</h1>
        <ol>${results.map((r) => `<li class="${r.ok ? "pass" : "fail"}">${r.ok ? "✓" : "✗"} ${r.name.replace(/</g, "&lt;")} <small>${r.ms.toFixed(0)} ms</small>${r.ok ? "" : `<pre>${r.error.replace(/</g, "&lt;")}</pre>`}</li>`).join("")}</ol>`;
    window.__testResults = { passed: results.length - failed.length, failed: failed.length, failures: failed.map((f) => ({ name: f.name, error: f.error })) };
    return window.__testResults;
}
