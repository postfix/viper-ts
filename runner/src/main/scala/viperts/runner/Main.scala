package viperts.runner

import java.nio.file.{Files, Path, Paths}

import ch.qos.logback.classic.{Level, Logger}
import org.slf4j.LoggerFactory
import spray.json._

object Main {
  private val Options = Seq("--input", "--config", "--output")

  def main(args: Array[String]): Unit = {
    // Nothing belongs on standard output, and Silicon prints some prover problems there directly.
    System.setOut(System.err)
    stopWhenStandardInputCloses()
    // Silicon writes debug messages to standard output when called as a library.
    LoggerFactory.getLogger(org.slf4j.Logger.ROOT_LOGGER_NAME).asInstanceOf[Logger].setLevel(Level.OFF)
    exit(run(args))
  }

  private def run(args: Array[String]): Int =
    try {
      val named = args.grouped(2).collect { case Array(name, value) => name -> value }.toMap
      require(args.length == 2 * Options.length && named.keySet == Options.toSet,
        "usage: --input <file.vpr> --config <config.json> --output <result.json>")
      val Seq(input, config, output) = Options.map(name => Paths.get(named(name)))
      // The result file is deleted and rewritten, so it must not be a file that the run reads.
      require(!Files.exists(output) || Seq(input, config).forall(read => !Files.exists(read) || !Files.isSameFile(read, output)),
        "the output file is the input or the configuration file")
      verify(input, config, output)
      0
    } catch {
      case e: Throwable =>
        e.printStackTrace()
        1
    }

  private def verify(input: Path, config: Path, output: Path): Unit = {
    val start = System.nanoTime()
    // A run that ends early must not leave an older result behind. A device such as /dev/full stays.
    if (Files.isRegularFile(output)) Files.delete(output)
    var options = Seq.empty[String]
    def write(report: SiliconRun.Report): Unit = {
      val elapsedMs = (System.nanoTime() - start) / 1000000
      val json = ResultJson.render(report.outcome, viper.silicon.Silicon.version, options,
        report.checkedMembers, report.errors, elapsedMs)
      Files.writeString(output, json.compactPrint + "\n")
    }

    try {
      options = siliconOptions(Files.readString(config))
      SiliconRun(input.toString, options)(write)
    } catch {
      // Whatever went wrong, the caller still gets a result file.
      case e: Throwable =>
        e.printStackTrace()
        write(SiliconRun.Report("internal_error", Nil, Seq(RunnerError(e.toString))))
    }
  }

  private def siliconOptions(text: String): Seq[String] = {
    val fields = text.parseJson.asJsObject.fields
    require(fields.keySet == Set("schemaVersion", "siliconOptions") && fields("schemaVersion") == JsNumber(1),
      "the configuration must have exactly schemaVersion 1 and siliconOptions")
    fields("siliconOptions") match {
      case JsArray(values) => values.map {
        case JsString(option) => option
        case other => throw new IllegalArgumentException(s"a Silicon option is not a string: $other")
      }
      case other => throw new IllegalArgumentException(s"siliconOptions is not a list: $other")
    }
  }

  // Viper-TS sends nothing: end of input means that it is gone.
  private def stopWhenStandardInputCloses(): Unit = {
    val watcher = new Thread(() => {
      try while (System.in.read() >= 0) {}
      finally exit(1)
    })
    watcher.setDaemon(true)
    watcher.start()
  }

  // halt, because Silicon's shutdown hooks and a verification that timed out may still hold Z3.
  private def exit(code: Int): Unit = {
    ProcessHandle.current().descendants().forEach(child => { child.destroyForcibly(); () })
    Runtime.getRuntime.halt(code)
  }
}
