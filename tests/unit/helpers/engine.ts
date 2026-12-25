// A container program that runs the module of the work folder with this process's Node.
export const ENGINE = `#!${process.execPath}
const args = process.argv.slice(2);
if (args[0] === "--version") console.log("podman version 5.0.0");
if (args[0] === "run") {
  const folder = args.find((one) => one.startsWith("--mount=")).match(/src=([^,]+)/)[1];
  const request = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
  // The test run of replay: this stand-in runs on the host and answers it as a confined container would.
  if (request.export === "id") return console.log(JSON.stringify({ index: 0, returned: request.inputs[0][0] }));
  import(folder + "/module.mjs").then((module) => request.inputs.forEach((input, index) => {
    const value = module[request.export](...input.map((one) => (one.type === "bigint" ? BigInt(one.value) : one.value)));
    console.log(JSON.stringify({ index, returned: { type: typeof value, value: typeof value === "bigint" ? String(value) : value } }));
  }));
}
`;
