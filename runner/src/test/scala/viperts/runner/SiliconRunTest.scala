package viperts.runner

import java.nio.file.{Files, Path}

import org.scalatest.funsuite.AnyFunSuite
import spray.json._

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
    Seq("--disableDefaultPlugins", s"--z3Exe=${PinnedZ3.path}")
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

  // The reasons that Z3 gives with the pinned Silicon and Z3, for claims that are false for an obvious reason
  // and for claims on which Z3 gives up. The plainly false claims here get "(incomplete quantifiers)", because
  // Silicon's own axioms have quantifiers: that reason does not tell a refutation from a give-up. The other
  // reasons appear for false claims too, such as `cubes42`. A missing permission gets no reason at all.
  private val NoQuantifiers = "(incomplete quantifiers)"
  private val Arithmetic = "(incomplete (theory arithmetic))"

  private val plainlyFalse = Seq(
    "literal" -> "method m() { assert false }",
    "number" -> "method m(x: Int) { assert x > 0 }",
    "postcondition" -> "method m(x: Int) returns (r: Int) ensures r > x { r := x }",
    "product" -> "method m(x: Int, y: Int) { assert x * y != 6 }",
    "square" -> "method m(x: Int) { assert x * x > x }",
    "field" -> "field v: Int\nmethod m(a: Ref, b: Ref) requires acc(a.v) && acc(b.v) { assert a.v == b.v }",
    "axiom" -> ("domain D { function g(x: Int): Int axiom a { forall x: Int :: {g(x)} g(x) > x } }\n" +
      "method m(x: Int) { assert g(x) > x + 1 }")
  )

  // True by Fermat's last theorem, which Z3 cannot prove.
  private val cubes =
    "method m(x: Int, y: Int, z: Int) requires x > 0 && y > 0 && z > 0 { assert x * x * x + y * y * y != z * z * z }"
  // False, as 42 is a sum of three cubes, but only of numbers with 17 digits.
  private val cubes42 = "method m(x: Int, y: Int, z: Int) { assert x * x * x + y * y * y + z * z * z != 42 }"

  // The proof options of src/backend/runner.ts. The reason is the one of Silicon's last query to Z3, and without
  // --counterexample that is a further check of `false` for every error, whose reason says nothing.
  private val productOptions = Seq("--exhaleMode=1", "--moreJoins=2", "--numberOfParallelVerifiers=1",
    "--numberOfErrorsToReport=0", "--counterexample=variables")

  // Silicon turns the time of --assertTimeout into a fixed number of Z3's resource units, not into a time.
  private val smallLimit = Seq("--assertTimeout=1")

  private def checked(text: String, extra: Seq[String]): (String, Seq[String], Seq[Option[String]]) = {
    val report = program(text, proverOptions ++ productOptions ++ extra)
    val rendered = ResultJson.render(report.outcome, "", Nil, report.checkedMembers, report.errors, 0).fields
    val errors = rendered("errors").asInstanceOf[JsArray].elements.map(_.asJsObject.fields)
    val reasons =
      errors.map(_.get("reasonUnknown").map { case JsString(text) => text; case other => fail(other.toString) })
    (report.outcome, errors.map(error => (error - "reasonUnknown").toString), reasons)
  }

  // Also shows that the option changes neither the outcome nor anything else of an error.
  private def reasonsOf(text: String, limit: Seq[String] = Nil): Seq[Option[String]] = {
    val (outcome, errors, reasons) = checked(text, limit :+ "--reportReasonUnknown")
    assert(checked(text, limit) == ((outcome, errors, reasons.map(_ => None))))
    assert(outcome == "verification_failure")
    reasons
  }

  private def reasonOf(text: String, limit: Seq[String] = Nil): Option[String] = reasonsOf(text, limit) match {
    case Seq(only) => only
    case other => fail(s"expected one error, got $other")
  }

  private val needsPermission = "assert a.v == 0"
  private val positive = "requires x > 0 && y > 0 && z > 0"
  private val fermat = "x * x * x + y * y * y != z * z * z"

  // Silicon asks Z3 nothing when there is no permission to look at, and still holds the reason of an earlier query.
  test("a missing permission gets no reason after a give-up in the same method") {
    val text = s"field v: Int\nmethod m(x: Int, y: Int, z: Int, a: Ref) $positive { assert $fermat\n $needsPermission }"
    assert(reasonsOf(text) == Seq(Some(Arithmetic), None))
  }

  test("a missing permission gets no reason after a give-up in an earlier method") {
    val text = s"field v: Int\nmethod m(x: Int, y: Int, z: Int) $positive { assert $fermat }\n" +
      s"method n(a: Ref) { $needsPermission }"
    assert(reasonsOf(text) == Seq(Some(Arithmetic), None))
  }

  test("a missing permission gets no reason after a proof that reached the resource limit") {
    val text = s"field v: Int\nmethod m(x: Int, y: Int, z: Int, a: Ref) $positive " +
      s"{ if ($fermat) { } else { }\n $needsPermission }"
    assert(reasonsOf(text, smallLimit) == Seq(None))
  }

  test("a missing permission gets no reason when nothing was given up before") {
    assert(reasonOf(s"field v: Int\nmethod m(a: Ref) { $needsPermission }") == None)
  }

  for ((name, text) <- plainlyFalse) {
    test(s"the plainly false claim '$name' gets the reason of incomplete quantifiers") {
      assert(reasonOf(text) == Some(NoQuantifiers))
      assert(reasonOf(text, smallLimit) == Some(NoQuantifiers))
    }
  }

  test("a failed division gets the reason of its own query") {
    assert(reasonOf("method m(x: Int) { var y: Int := 1 / x }") == Some(NoQuantifiers))
  }

  test("a give-up on nonlinear arithmetic names the arithmetic, also for a claim that is false") {
    assert(reasonOf(cubes) == Some(Arithmetic))
    assert(reasonOf(cubes42) == Some(Arithmetic))
  }

  test("a give-up at the resource limit is canceled, also for a claim that is false") {
    assert(reasonOf(cubes, smallLimit) == Some("canceled"))
    assert(reasonOf(cubes42, smallLimit) == Some("canceled"))
  }

  test("the option does not change a proof that succeeds") {
    val text = "method m(x: Int) returns (r: Int) requires x > 0 ensures r > 1 { r := x + 1 }"
    for (extra <- Seq(Nil, Seq("--reportReasonUnknown"))) {
      val report = program(text, proverOptions ++ extra)
      assert(report.outcome == "success" && report.checkedMembers == Seq("m") && report.errors.isEmpty)
    }
  }

  test("stopBounded returns after the timeout when shutdown hangs") {
    val latch = new java.util.concurrent.CountDownLatch(1)
    try {
      val start = System.nanoTime()
      SiliconRun.stopBounded(latch.await(), timeoutMs = 100L)
      val elapsedMs = (System.nanoTime() - start) / 1000000L
      assert(elapsedMs >= 80L && elapsedMs < 2000L)
    } finally latch.countDown()
  }
}
