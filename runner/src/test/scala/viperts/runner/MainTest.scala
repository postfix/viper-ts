package viperts.runner

import java.nio.file.{Files, Path}
import java.util.concurrent.TimeUnit

import scala.jdk.CollectionConverters._

import org.scalatest.funsuite.AnyFunSuite
import spray.json._

/** Main ends its process, so each test starts one. */
class MainTest extends AnyFunSuite {

  private def withFolder(body: Path => Unit): Unit = {
    val folder = Files.createTempDirectory("viperts")
    try body(folder)
    finally Files.walk(folder).iterator.asScala.toSeq.reverse.foreach(Files.delete)
  }

  private def file(folder: Path, name: String, text: String): Path = Files.writeString(folder.resolve(name), text)

  private def executable(folder: Path, name: String, script: String): Path = {
    val path = file(folder, name, "#!/bin/sh\n" + script + "\n")
    path.toFile.setExecutable(true)
    path
  }

  private def start(folder: Path, input: Path, config: String): Process =
    launch(folder, input, file(folder, "config.json", config), folder.resolve("result.json"))

  private def launch(folder: Path, input: Path, config: Path, output: Path): Process = {
    val java = Path.of(System.getProperty("java.home"), "bin", "java").toString
    new ProcessBuilder(java, "-Xss128m", "-XX:-UsePerfData", s"-Djava.io.tmpdir=$folder",
      "-cp", System.getProperty("java.class.path"), "viperts.runner.Main",
      "--input", input.toString,
      "--config", config.toString,
      "--output", output.toString)
      .redirectOutput(folder.resolve("stdout").toFile)
      .redirectError(folder.resolve("stderr").toFile)
      .start()
  }

  private def exitCode(process: Process): Int = {
    val ended = process.waitFor(60, TimeUnit.SECONDS)
    if (!ended) process.destroyForcibly()
    assert(ended, "the runner did not end")
    process.exitValue()
  }

  private def eventually(condition: => Boolean): Boolean =
    Iterator.continually { Thread.sleep(50); condition }.take(600).contains(true)

  private def result(folder: Path): Map[String, JsValue] =
    Files.readString(folder.resolve("result.json")).parseJson.asJsObject.fields

  test("a configuration with an unknown field is internal_error") {
    withFolder { folder =>
      val input = file(folder, "p.vpr", "method m() {}")
      val process = start(folder, input, """{"schemaVersion": 1, "siliconOptions": [], "extra": 1}""")
      assert(exitCode(process) == 0)
      assert(result(folder)("outcome") == JsString("internal_error"))
    }
  }

  test("an old result is gone before the run, and closing standard input stops the runner and its prover") {
    withFolder { folder =>
      val input = file(folder, "p.vpr", "method m() {}")
      file(folder, "result.json", """{"outcome": "success"}""")
      // A prover that never answers, so that the run is still going when standard input closes.
      val pid = folder.resolve("pid")
      val z3 = executable(folder, "z3", s"echo $$$$ > $pid.tmp; mv $pid.tmp $pid; exec sleep 600")
      val process = start(folder, input, s"""{"schemaVersion": 1, "siliconOptions": ["--z3Exe=$z3"]}""")
      try {
        assert(eventually(Files.exists(pid)), "the prover did not start")
        val prover = ProcessHandle.of(Files.readString(pid).trim.toLong)
        assert(!Files.exists(folder.resolve("result.json")))
        process.getOutputStream.close()
        assert(exitCode(process) == 1)
        assert(!Files.exists(folder.resolve("result.json")))
        assert(eventually(!prover.map[Boolean](_.isAlive).orElse(false)), "the prover is still running")
      } finally { process.destroyForcibly(); () }
    }
  }

  test("an output that is the input or the configuration, also through a link, is refused and nothing is deleted") {
    withFolder { folder =>
      val text = "method m() {}"
      val configText = """{"schemaVersion": 1, "siliconOptions": []}"""
      val input = file(folder, "p.vpr", text)
      val config = file(folder, "config.json", configText)
      def link(name: String, target: Path): Path = Files.createSymbolicLink(folder.resolve(name), target)
      val cases = Seq(
        (input, input),
        (input, link("to-input", input)),
        (link("input-link", input), input),
        (input, Files.createLink(folder.resolve("hard-input"), input)),
        (input, config),
        (input, link("to-config", config)))
      for ((in, out) <- cases) {
        assert(exitCode(launch(folder, in, config, out)) == 1, s"--input $in --output $out")
        assert(Files.exists(out) && Files.readString(input) == text && Files.readString(config) == configText)
      }
    }
  }

  test("nothing reaches standard output when Z3 dies while giving a model") {
    val pinned = PinnedZ3.path
    withFolder { folder =>
      val input = file(folder, "p.vpr", "method m(x: Int) ensures x > 0 {}")
      val z3 = executable(folder, "z3",
        s"""while IFS= read -r line; do case $$line in "(get-model"*) exit ;; esac; printf '%s\\n' "$$line"; done | "$pinned" "$$@"""")
      val process = start(folder, input,
        s"""{"schemaVersion": 1, "siliconOptions": ["--counterexample=variables", "--exhaleMode=1", "--z3Exe=$z3"]}""")
      assert(exitCode(process) == 0)
      assert(result(folder)("outcome") == JsString("internal_error"))
      assert(Files.size(folder.resolve("stdout")) == 0)
    }
  }
}
