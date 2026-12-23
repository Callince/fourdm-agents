// Code Fixer: put an approved change live. Started DETACHED by the app, because step 4 restarts the app.
//   node scripts/fixer-deploy.mjs <session-id> <launchd-label> <port> <health-path> <snapshot-commit> <sessions-dir> <commit-message>
// Steps: type check → keep the current build → build → restart → health check → record the change.
// If the build fails the old build is put back. If the app does not come up healthy, the code AND the
// build go back to the restore point and the app is restarted again. Status: <sessions-dir>/<id>.deploy.json
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const [id, label, port, health, snap, dir, message = "Code Fixer change"] = process.argv.slice(2);
const root = process.cwd();
const statusFile = path.join(dir, `${id}.deploy.json`);
const logFile = path.join(dir, `${id}.deploy.log`);
const NO_RESTART = process.env.FIXER_NO_RESTART === "1";
const state = { state: "running", step: "", steps: [], error: null, commit: null, startedAt: new Date().toISOString(), finishedAt: null };
const save = () => { fs.writeFileSync(statusFile + ".tmp", JSON.stringify(state, null, 1)); fs.renameSync(statusFile + ".tmp", statusFile); };
const log = (s) => fs.appendFileSync(logFile, s.endsWith("\n") ? s : s + "\n");
const begin = (name) => { state.step = name; state.steps.push({ name, ok: null, at: new Date().toISOString() }); save(); log(`\n── ${name}`); };
const end = (ok, detail) => { const s = state.steps[state.steps.length - 1]; s.ok = ok; if (detail) s.detail = String(detail).slice(0, 600); save(); };
const finish = (st, error = null) => { state.state = st; state.error = error; state.step = ""; state.finishedAt = new Date().toISOString(); save(); process.exit(0); };
const env = { ...process.env, PATH: `${path.dirname(process.execPath)}:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin`, NODE_ENV: "production", CI: "1" };
delete env.ANTHROPIC_API_KEY;

function run(cmd, args, timeoutMs = 600_000) {
  const r = spawnSync(cmd, args, { cwd: root, env, encoding: "utf8", timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  log(out);
  return { ok: r.status === 0, out };
}
const tail = (s, n = 40) => s.trim().split("\n").filter((l) => l.trim()).slice(-n).join("\n");
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function restart() {
  if (NO_RESTART) return true;
  if (process.platform === "darwin") {
    const uid = execFileSync("id", ["-u"], { encoding: "utf8" }).trim();
    return run("launchctl", ["kickstart", "-k", `gui/${uid}/${label}`], 60_000).ok;
  }
  // No launchd outside macOS. In a container the app's own process is the container's PID 1 (see the
  // Dockerfile's `exec` in CMD) — killing it exits the container, and Docker's `restart: unless-stopped`
  // policy (docker-compose.yml) brings it straight back up running the code/build just written to disk.
  return run("fuser", ["-k", "-n", "tcp", String(port)], 15_000).ok;
}
function healthy(seconds = 90) {
  if (NO_RESTART) return true;
  const until = Date.now() + seconds * 1000;
  sleep(3000);
  while (Date.now() < until) {
    const r = spawnSync("curl", ["-s", "-o", "/dev/null", "-w", "%{http_code}", "-m", "8", `http://127.0.0.1:${port}${health}`], { encoding: "utf8" });
    const code = Number(r.stdout);
    if (code >= 200 && code < 400) {
      // The health path answers; make sure a real page renders too.
      const p = spawnSync("curl", ["-s", "-o", "/dev/null", "-w", "%{http_code}", "-m", "15", `http://127.0.0.1:${port}/login`], { encoding: "utf8" });
      if (Number(p.stdout) >= 200 && Number(p.stdout) < 400) return true;
    }
    sleep(2500);
  }
  return false;
}
const prev = path.join(root, ".next-prev"), cur = path.join(root, ".next");
function restoreBuild() {
  if (!fs.existsSync(prev)) return false;
  fs.rmSync(cur, { recursive: true, force: true });
  fs.renameSync(prev, cur);
  return true;
}

try {
  save();
  begin("Type check");
  const tsc = run(process.execPath, ["node_modules/typescript/bin/tsc", "--noEmit", "-p", "."]);
  end(tsc.ok, tsc.ok ? undefined : tail(tsc.out, 25));
  if (!tsc.ok) finish("failed", `The type check found errors, so nothing was built and the running application was not touched.\n\n${tail(tsc.out, 25)}`);

  begin("Keep the current build");
  fs.rmSync(prev, { recursive: true, force: true });
  if (fs.existsSync(cur)) {
    const cp = spawnSync("cp", ["-Rc", cur, prev]); // APFS clone: instant, no extra disk
    if (cp.status !== 0) spawnSync("cp", ["-R", cur, prev]);
  }
  end(true);

  begin("Build");
  const build = run(process.execPath, ["node_modules/next/dist/bin/next", "build"], 900_000);
  end(build.ok, build.ok ? undefined : tail(build.out, 30));
  if (!build.ok) {
    begin("Put the previous build back");
    const back = restoreBuild();
    const up = back && restart() && healthy();
    end(!!up);
    finish("failed", `The build failed. The previous build was put back${up ? " and the application is running as before" : ""}; the code changes are still in place for the developer agent to correct.\n\n${tail(build.out, 30)}`);
  }

  begin("Restart the application");
  const rs = restart();
  end(rs);

  begin("Health check");
  const ok = rs && healthy();
  end(ok);
  if (!ok) {
    begin("Roll back to the restore point");
    run("git", ["reset", "-q", "--hard", snap]);
    run("git", ["clean", "-fdq"]);
    restoreBuild();
    const up = restart() && healthy();
    end(up);
    finish("rolled_back", up
      ? "The application did not come up healthy with the change, so the code and the build were put back to the restore point and it is running as before."
      : "The application did not come up healthy with the change. The code and build were put back, but it is still not answering — check the service log.");
  }

  begin("Record the change");
  run("git", ["add", "-A"]);
  run("git", ["commit", "-q", "--allow-empty", "-m", message.slice(0, 200)]);
  state.commit = run("git", ["rev-parse", "HEAD"]).out.trim().split("\n").pop();
  fs.rmSync(prev, { recursive: true, force: true });
  end(true);
  finish("live");
} catch (e) {
  log(String(e?.stack ?? e));
  finish("failed", `The deploy script itself failed: ${String(e?.message ?? e).slice(0, 400)}`);
}
