import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

// Match the stored key only to the user's own provider URL, never project config.
export async function gatewayEnv(ctx, env, config) {
  const connection = ctx.integration?.connection;
  if (env.OMNIROUTE_API_KEY || !connection) return env;
  try {
    const file = join(homedir(), ".config/opencode/opencode.json");
    const profile = config ?? JSON.parse(await readFile(file, "utf8"));
    const options = profile.plugins.find(p =>
      p?.package === "@omniroute/opencode-plugin-v2" &&
      (p.options?.providerId ?? "omniroute") === "omniroute"
    )?.options;
    const url = new URL(options.baseURL);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return env;
    const active = await connection.active("omniroute");
    if (!active) return env;
    const credential = await connection.resolve(active);
    if (credential?.type !== "key" || !credential.key) return env;
    return {...env, OMNIROUTE_BASE_URL:url.href, OMNIROUTE_API_KEY:credential.key};
  } catch {
    return env;
  }
}
