import { runFiles } from "./coaching-replay.mjs";

for (const { decisions, ...game } of runFiles(process.argv.slice(2))) {
  console.log(JSON.stringify(process.argv.includes("--debug") ? { ...game, decisions } : game));
}
