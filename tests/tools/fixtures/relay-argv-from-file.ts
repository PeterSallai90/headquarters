// Test helper for #110: runs tools/channel/relay.ts with arguments read from a JSON file, because
// Windows limits command lines and environment variables to 32,767 characters.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const argsFile = process.env.HQ_TEST_ARGS_FILE;
if (!argsFile) throw new Error("HQ_TEST_ARGS_FILE is not set");
const args: string[] = JSON.parse(fs.readFileSync(argsFile, "utf8"));
process.argv.splice(2, Infinity, ...args);
const relay = path.resolve(import.meta.dirname, "..", "..", "..", "tools", "channel", "relay.ts");
await import(pathToFileURL(relay).href);
