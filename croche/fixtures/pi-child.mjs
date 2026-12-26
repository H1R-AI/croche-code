// Run the adapter over real IPC with the test standing in for the launcher.
import {runPi} from "../adapter.mjs";

await runPi(process.argv.slice(2));
process.exit(process.exitCode||0);
