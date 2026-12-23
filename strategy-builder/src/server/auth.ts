import "server-only";
import { createAuth } from "@fourdm/core/auth";
import { sys, sysOne } from "./db";

// Sign-in and sessions are shared code (@fourdm/core, ../fourdm-core), set up here with this app's cookie name.
export type { AgencyRole, TenantRole, Auth } from "@fourdm/core/auth";
export { hashPassword, verifyPassword, sha256, loginThrottle, loginFailed, loginOk } from "@fourdm/core/auth";

export const { SESSION_COOKIE, createSession, destroySession, destroyAllSessions, authorizedTenants, getAuth, setActiveTenant } =
  createAuth({ app: "strategy", cookie: "sb_session", envPrefix: "SB", sys, sysOne, hideWorkspaceTenants: true });
