import { execFileSync } from "node:child_process";

const generatedDirectories = /^(?:node_modules|dist(?:-firefox)?|playwright-report|test-results|scratch)\//;
const localOnly = /^(?:\.agents\/|[^/]+\.(?:csv|mp4)$|(?:koan-plus-screenshots-|koan_plus_store_screenshots_)[^/]*\/)/i;
const localEnvironment = /(?:^|\/)\.env(?:$|\.)/;
const environmentTemplate = /(?:^|\/)\.env(?:\.[^/]+)?\.example$/;
const privateKeyFile = /\.(?:p12|pfx|key|pem)$/i;
const releaseOrTraceArchive = /^(?:[^/]+\.zip)$|(?:^|\/)trace\.zip$/;

const trackedFiles = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0");
const unexpectedFiles = trackedFiles.filter((file) =>
  generatedDirectories.test(file) || localOnly.test(file) ||
  (localEnvironment.test(file) && !environmentTemplate.test(file)) ||
  privateKeyFile.test(file) ||
  releaseOrTraceArchive.test(file),
);

if (unexpectedFiles.length) {
  console.error("Remove generated outputs and local sensitive files from Git before submitting.");
  for (const file of unexpectedFiles) console.error(JSON.stringify(file));
  process.exitCode = 1;
}
