#!/usr/bin/env node
// Commands are added in later steps. Until then every command line is invalid.
process.stdout.write(
  JSON.stringify({
    status: "INPUT_ERROR",
    reasonCode: "INVALID_ARGUMENTS",
    message: "Missing or unknown command",
  }) + "\n",
);
process.exitCode = 2;
