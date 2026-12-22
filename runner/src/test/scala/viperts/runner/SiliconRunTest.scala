package viperts.runner

import java.nio.file.{Files, Path}

import org.scalatest.funsuite.AnyFunSuite

class SiliconRunTest extends AnyFunSuite {

  private def run(input: String, options: Seq[String]): SiliconRun.Report = {
    var written = Seq.empty[SiliconRun.Report]
    SiliconRun(input, options)(report => written :+= report)
    assert(written.size == 1)
    written.head
  }

  private def program(text: String, options: Seq[String]): SiliconRun.Report = {
    val file = Files.createTempFile("viperts", ".vpr")
    try run(Files.writeString(file, text).toString, options)
    finally Files.delete(file)
  }

  private def proverOptions: Seq[String] = {
    assume(sys.env.contains("Z3_EXE"), "Z3_EXE names the pinned Z3")
    Seq("--disableDefaultPlugins", s"--z3Exe=${sys.env("Z3_EXE")}")
  }

  test("a type error in the input is input_error") {
    val report = program("method m() { var b: Bool := 1 }", Nil)
    assert(report.outcome == "input_error" && report.errors.map(_.fullId) == Seq("typechecker.error"))
  }

  test("an input that cannot be read is internal_error and names the file") {
    val directory: Path = Files.createTempDirectory("viperts")
    try {
      for (input <- Seq(directory.toString, directory.resolve("absent.vpr").toString)) {
        val report = run(input, Nil)
        assert(report.outcome == "internal_error")
        assert(report.errors.exists(e => e.fullId == "runner.error" && e.readableMessage.contains(input)))
      }
    } finally Files.delete(directory)
  }

  test("an option that Silicon rejects is internal_error") {
    val report = program("method m() {}", Seq("--noSuchOption"))
    assert(report.outcome == "internal_error")
    assert(report.errors.exists(_.readableMessage.contains("noSuchOption")))
  }

  test("a method without a body is not listed as checked") {
    val report = program("method a() ensures false\nmethod m() ensures 1 == 2 { a() }", proverOptions)
    assert(report.outcome == "success" && report.checkedMembers == Seq("m"))
  }

  test("functions without a body and predicates are not listed as checked") {
    val report = program(
      """method abs(x: Int) returns (r: Int) ensures false
        |function f(x: Int): Int ensures false
        |predicate P(x: Int)
        |method real() {}""".stripMargin, proverOptions)
    assert(report.outcome == "success" && report.checkedMembers == Seq("real"))
  }
}
