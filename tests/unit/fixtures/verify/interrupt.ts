// Runs verify with a compiler that never answers, so that the parent can interrupt it.
import { verify } from "../../../../src/verify.ts";

const { output } = await verify(JSON.parse(process.argv[2]!));
console.log(JSON.stringify(output));
