// Starts or finds the daemon for a state folder, as the CLI does, and prints its pid. Spawned several
// times at once by test/daemon.test.ts. It is also the daemon's entry script, so it handles __daemon.
import { ensureDaemon } from "../../src/client.ts";
import { runDaemon } from "../../src/daemon.ts";

if (process.argv[2] === "__daemon") await runDaemon(process.env.LABRATS_HOME!);
else console.log((await ensureDaemon(process.argv[2]!)).pid);
