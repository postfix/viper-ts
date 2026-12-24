import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// The runner JAR is pinned by its hash, and a build from other files gives another JAR. These are the SHA-256
// hashes of the files from which the pinned JAR was built (commit 3f3e9ea), kept outside the JAR. Change them
// only together with tools.runner.sha256 in toolchain.lock.json, after the JAR was built again from those files.
const PINNED_JAR = "523573dd6df06f59a590700213f39e2db82324b733651c10ad9ed86551378081";
const BUILT_FROM: Record<string, string> = {
  "LICENSE": "41613c6061a80ad04e43b03438af1de9c9e0abd32ab20aaae1ef227f1962167f",
  "NOTICE": "89398d1dff159b42c8af3b07867af805cab11871d1062da0c07400b6089c19f4",
  "runner/LICENSE": "fab3dd6bdab226f1c08630b1dd917e11fcb4ec5e1e020e2c16f83a0a13863e85",
  "runner/build.sbt": "4727d67105788167668e8e8b9e6af0a82c0a786333bbfa3b0fb4e56faa8c4105",
  "runner/licenses/Apache-2.0.txt": "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30",
  "runner/licenses/CC-BY-2.5.txt": "82d2eddedf451177a12c9753e518352f7f90fd4ca3542111c499be981e9a9600",
  "runner/licenses/EPL-1.0.txt": "04132df1d27e9f0062df1503f88af2cc4ce4e7c75d0fe6eea5eda636bb2920bb",
  "runner/licenses/EPL-2.0.txt": "0becf16567beb77fa252b7664631dd177c8f9a1889e48995b45379c7130e5303",
  "runner/licenses/LGPL-2.1.txt": "96881ccd754f3184722ebf5e10908426e8427a32e4a70e899feb29e654ed8ea0",
  "runner/licenses/LIBRARIES": "fd326b826fc17b295a3a407ecc2ab7fea4770ffcedb31c3a6343cb790d8f221c",
  "runner/licenses/ORIGINS": "1fe52576935c97251a9f4f90118a5bf96b3b285a07af2c68d6bb6fb7b07898f2",
  "runner/licenses/checker-framework-LICENSE.txt": "8ba1501ae6ff8fbc2ff434c00b367bc57dfbe8db7b3684e208d48f6d4049d91b",
  "runner/licenses/commons-io-NOTICE.txt": "0c59ed651be6403e5565c67a8d500e45673717edf2361b0b5f76e9e9e0895370",
  "runner/licenses/commons-pool2-NOTICE.txt": "4f8e1e1d1c5fad5583a11be1b4b0cd1bdf7f59a56dee64e6f5e90dfdca63d35b",
  "runner/licenses/embedded-code-NOTICE.txt": "68d8a73e29386cc4c1bff0371900c5a005a074863a31142372b4fd4a93d3ba00",
  "runner/licenses/fastparse-LICENSE.txt": "c4428462d2886dc4d3b630eb4d73ac99aee1924e0fb8c3859687e2ceb43eb65e",
  "runner/licenses/geny-LICENSE.txt": "f8a443667d027fd656ab15ad601b7a12489f3f8bbe0ee528b558a0b7fd1863db",
  "runner/licenses/jawn-README.md": "7d08bb42db896da10d2e339854e5015cd4070f7ceac05d1bcf099e44bbf88022",
  "runner/licenses/jsr305-jcip-NOTICE.txt": "3e497f6f2b8fb7a8b7562cc7e788cce0b1a12bb77d18ecb69dd7e1b33c8d7b47",
  "runner/licenses/logback-LICENSE.txt": "94a99c6ee7e8b5ba3ef66a1d234c22a55c149e93584040d66a7f6694d552e7ea",
  "runner/licenses/requests-LICENSE.txt": "3547ca57869ebf752e4b917a9843ef285bc9a84c458c918b0657ba176b5f5f22",
  "runner/licenses/scala-LICENSE.txt": "c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4",
  "runner/licenses/scala-NOTICE.txt": "50ce10d50898ba07e632c8913b34098521416d6eed480d44edca93bd92344a45",
  "runner/licenses/scala-collection-compat-NOTICE.txt": "8cd0a0728f5d995f48c8668931d8f310fcefdf9165fc9740143fe5b46f7bbeb1",
  "runner/licenses/scala-doc-LICENSE.md": "e2ca1dada0810bc6a08a21d4f4ee1209f1e95c4fa2842dc69422be207988d6de",
  "runner/licenses/scala-parser-combinators-NOTICE.txt": "7505d8613e46baa389c660528530ca15ebae73e950c53a1cbd3158a18c716320",
  "runner/licenses/scalatest-NOTICE.txt": "e6a30710831e176196517f1ee70637fab535cfc3f6e3073cda2ecfe5a418a19b",
  "runner/licenses/scallop-LICENSE.txt": "1a1897d3a23bc0010b4e1ec6ee7bf121b38a639a48090bc2fbf4042911fa4ea3",
  "runner/licenses/slf4j-LICENSE.txt": "899cb2e2f92e74ec969e477503c6442fb50bec5d523bc87dc40bad3419113c3b",
  "runner/licenses/sourcecode-LICENSE.txt": "90320c4bcccf8df57cc5d6f7b0b1778231ae87c64fe5405bae45af4ff9f87e8e",
  "runner/licenses/upickle-LICENSE.txt": "fc06ee462a6d140906b364eb86b1f0c86fc9134827f7605df49b84190d1e2120",
  "runner/licenses/z3-LICENSE.txt": "e617cad2ab9347e3129c2b171e87909332174e17961c5c3412d0799469111337",
  "runner/project/build.properties": "ac2fd3084c04237403800632cb0d5da979bf0dfa9bf88a1b83eac7b50f08b6b2",
  "runner/project/plugins.sbt": "a0ae25f080f8a98c041cabb445b51e6f64178bdec6a0eaff13edba7e6aea131f",
  "runner/src/main/scala/viperts/runner/Main.scala": "657c3ccd10530414d855a4b7e250fd573888d46f34f258d0e7b5d0b429dc7f35",
  "runner/src/main/scala/viperts/runner/ResultJson.scala": "ec0bfb2a3997d8282f56ab98a4b92567836d0104207556e0d4af2c86ffa5b6a7",
  "runner/src/main/scala/viperts/runner/SiliconRun.scala": "e2662893beab3a31d90399bf050e60cb3160eed775d0307a3acc7e83443e313c"
};

// What goes into the JAR. Silicon and Silver are pinned by their commits, and the Scala tests do not go into it.
const INPUTS = ["NOTICE", "LICENSE", "runner/LICENSE", "runner/licenses", "runner/src/main", "runner/build.sbt", "runner/project"];

const root = fileURLToPath(new URL("../../", import.meta.url));

// The files of a path, without the folders that a build makes.
function files(path: string): string[] {
  try {
    return readdirSync(join(root, path), { withFileTypes: true })
      .filter((entry) => !(entry.isDirectory() && ["target", "project"].includes(entry.name)))
      .flatMap((entry) => files(`${path}/${entry.name}`));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOTDIR") return [path];
    throw error;
  }
}

test("the pinned runner JAR was built from the files as they are", () => {
  const lock = JSON.parse(readFileSync(join(root, "toolchain.lock.json"), "utf8"));
  assert.equal(lock.tools.runner.sha256, PINNED_JAR, "another JAR is pinned: record the files from which it was built");
  const now = Object.fromEntries(INPUTS.flatMap(files).map((path) =>
    [path, createHash("sha256").update(readFileSync(join(root, path))).digest("hex")]));
  const differ = [...new Set([...Object.keys(BUILT_FROM), ...Object.keys(now)])].sort()
    .filter((path) => BUILT_FROM[path] !== now[path]);
  assert.deepEqual(differ, [], `not the content from which the pinned runner JAR was built: ${differ.join(", ")}. ` +
    "A build from these files gives another JAR than toolchain.lock.json pins. Restore them, or build the JAR again and pin it.");
});
