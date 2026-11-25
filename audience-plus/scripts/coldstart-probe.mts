// Probe: can we drive real route handlers from a script against a COLD, EMPTY database?
import { call, ok, note, section, summary } from "./coldstart-kit.mjs";
import * as SETUP from "../src/app/api/auth/setup/route";
import * as STATE from "../src/app/api/auth/state/route";
import * as ME from "../src/app/api/me/route";

if (!process.env.AUDIENCE_DATA_DIR || process.env.AUDIENCE_DATA_DIR.endsWith("apdata-template")) {
  throw new Error("Point AUDIENCE_DATA_DIR at an EMPTY scratch dir");
}

section("cold install, before anybody signs up");
const st0 = await call(STATE, "GET", "/api/auth/state");
note("GET /api/auth/state", st0);
ok(st0.status === 200, "auth/state answers on an empty install", st0);

const me0 = await call(ME, "GET", "/api/me");
ok(me0.status === 401, "GET /api/me with no session is 401", me0);

section("sign-up (no demo brand)");
const su = await call(SETUP, "POST", "/api/auth/setup", {
  body: { agencyName: "Northline Digital", name: "Priya Sharma", email: "priya@northline.example", password: "correct horse battery", loadDemo: false },
});
note("POST /api/auth/setup", su);
ok(su.status === 200, "sign-up succeeded", su);

const me1 = await call(ME, "GET", "/api/me");
note("GET /api/me after sign-up", me1);
ok(me1.status === 200, "the session cookie survived into the next call", me1);

summary();
process.exit(0);
