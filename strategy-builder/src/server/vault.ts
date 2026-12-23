import "server-only";
import { createVault } from "@fourdm/core/vault";
import { DATA_DIR } from "./db";

// The secrets vault is shared code (@fourdm/core, ../fourdm-core), set up here with this app's key and data folder.
export type { Secret } from "@fourdm/core/vault";
export { maskHint } from "@fourdm/core/vault";

export const { sealForTenant, openForTenant, sealAgency, openAgency, putCredential, getCredential, rotateTenantKey } =
  createVault({ app: "strategy", envPrefix: "SB", dataDir: DATA_DIR });
