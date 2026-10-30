import { parentPort, workerData } from "node:worker_threads";
import { ripgrep } from "ripgrep";
import { executeRipgrepWorker } from "./ripgrep-worker-runtime.js";

if (!parentPort) throw new Error("Search worker requires a parent port");
void executeRipgrepWorker(ripgrep, workerData, parentPort);
