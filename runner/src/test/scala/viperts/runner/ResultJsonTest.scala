package viperts.runner

import java.nio.file.Paths

import org.scalatest.funsuite.AnyFunSuite
import spray.json._
import viper.silicon.interfaces.SiliconFailureContext
import viper.silicon.reporting.ProverInteractionFailed
import viper.silver.ast
import viper.silver.verifier.{AbstractError, Failure, Success, TimeoutOccurred, AbortedExceptionally}
import viper.silver.verifier.{errors, reasons}
import viper.silver.verifier.{ApplicationEntry, ConstantEntry, Model, SimpleCounterexample}

class ResultJsonTest extends AnyFunSuite {

  private val rejected: AbstractError = {
    val assert = ast.Assert(ast.FalseLit()())()
    errors.AssertFailed(assert, reasons.AssertionFalse(assert.exp))
  }

  private val kinds: Map[Char, AbstractError] = Map(
    'V' -> rejected,
    'O' -> AbortedExceptionally(new RuntimeException("boom")),
    'T' -> TimeoutOccurred(1, "second(s)"),
    'M' -> ProverInteractionFailed("z3", """Unexpected output of prover: (error "out of memory")""").asViperError,
    'Z' -> ProverInteractionFailed("z3", "Interaction with prover yielded null.").asViperError,
    // Z3 out of memory in the check of `assert false`, as Silicon reports it.
    'X' -> AbortedExceptionally(new MatchError("(error \"out of memory\")"))
  )

  // Every mix of the five kinds, with the outcome from the design's failure rules.
  private val expected = Seq(
    "" -> "internal_error",
    "V" -> "verification_failure", "O" -> "internal_error", "T" -> "timeout",
    "M" -> "out_of_memory", "Z" -> "internal_error",
    "VO" -> "internal_error", "VT" -> "timeout", "VM" -> "out_of_memory", "VZ" -> "internal_error",
    "OT" -> "internal_error", "OM" -> "internal_error", "OZ" -> "internal_error",
    "TM" -> "out_of_memory", "TZ" -> "internal_error", "MZ" -> "internal_error",
    "VOT" -> "internal_error", "VOM" -> "internal_error", "VOZ" -> "internal_error",
    "VTM" -> "out_of_memory", "VTZ" -> "internal_error", "VMZ" -> "internal_error",
    "OTM" -> "internal_error", "OTZ" -> "internal_error", "OMZ" -> "internal_error",
    "TMZ" -> "internal_error",
    "VOTM" -> "internal_error", "VOTZ" -> "internal_error", "VOMZ" -> "internal_error",
    "VTMZ" -> "internal_error", "OTMZ" -> "internal_error",
    "VOTMZ" -> "internal_error"
  )

  test("the table lists every mix once") {
    assert(expected.map(_._1.toSet).toSet.size == 32 && expected.size == 32)
  }

  for ((mix, outcome) <- expected) {
    test(s"failure with [$mix] is $outcome") {
      val list = mix.toSeq.map(kinds)
      assert(ResultJson.outcome(Failure(list)) == outcome)
      assert(ResultJson.outcome(Failure(list.reverse)) == outcome)
    }
  }

  // An exception that carries Z3's memory error, mixed with each other kind.
  for ((mix, outcome) <- Seq("X" -> "out_of_memory", "XV" -> "out_of_memory", "XT" -> "out_of_memory",
                             "XM" -> "out_of_memory", "XO" -> "internal_error", "XZ" -> "internal_error")) {
    test(s"failure with [$mix] is $outcome") {
      assert(ResultJson.outcome(Failure(mix.toSeq.map(kinds))) == outcome)
    }
  }

  test("success") {
    assert(ResultJson.outcome(Success) == "success")
  }

  test("renders a rejected obligation with its member, positions and counterexample") {
    val at = ast.SourcePosition(Paths.get("p.vpr"), ast.LineColumnPosition(2, 11), ast.LineColumnPosition(3, 4))
    val clause = ast.FalseLit()(at)
    val error = errors.PostconditionViolated(clause, ast.Method("m_f", Nil, Nil, Nil, Nil, None)())
      .dueTo(reasons.AssertionFalse(clause))
    error.scope = Some(ast.Method("m_f", Nil, Nil, Nil, Nil, None)())
    val model = Model(Map("v0_x" -> ApplicationEntry("-", Seq(ConstantEntry("5")))))
    error.failureContexts = Seq(SiliconFailureContext(Nil, Some(SimpleCounterexample(model)), None))

    val json = ResultJson.render("verification_failure", "1.1", Seq("--exhaleMode=1"), Seq("m_f"), Seq(error), 7)

    val entry = json.fields("errors").asInstanceOf[JsArray].elements.head.asJsObject
    assert(entry.fields("message").convertTo[String](DefaultJsonProtocol.StringJsonFormat).nonEmpty)
    assert(!entry.fields("message").toString.contains("counterexample"))
    assert(JsObject(json.fields + ("errors" -> JsArray(JsObject(entry.fields - "message")))) ==
      """{"schemaVersion": 1, "outcome": "verification_failure", "siliconVersion": "1.1",
          "options": ["--exhaleMode=1"], "checkedMembers": ["m_f"], "elapsedMs": 7,
          "errors": [{"kind": "postcondition.violated", "reason": "assertion.false", "member": "m_f",
            "start": {"line": 2, "column": 11}, "end": {"line": 3, "column": 4},
            "counterexample": {"v0_x": "(- 5)"}}]}""".parseJson)
  }

  // Silicon gives null when the failed check asked Z3 nothing.
  test("renders the reason that Z3 gave for an unknown answer as its own field, and leaves out a missing one") {
    def withReason(reason: Option[String]) = {
      val error = errors.AssertFailed(ast.Assert(ast.FalseLit()())(), reasons.AssertionFalse(ast.FalseLit()()))
      error.failureContexts = Seq(SiliconFailureContext(Nil, None, reason))
      ResultJson.render("verification_failure", "1.1", Nil, Nil, Seq(error), 1)
        .fields("errors").asInstanceOf[JsArray].elements.head.asJsObject.fields.get("reasonUnknown")
    }
    assert(withReason(Some("(incomplete quantifiers)")) == Some(JsString("(incomplete quantifiers)")))
    assert(withReason(Some(null)) == None)
    assert(withReason(None) == None)
  }

  test("finds reasonUnknown in a later SiliconFailureContext when an earlier context has none") {
    for (earlier <- Seq(None, Some(null))) {
      val error = errors.AssertFailed(ast.Assert(ast.FalseLit()())(), reasons.AssertionFalse(ast.FalseLit()()))
      error.failureContexts = Seq(
        SiliconFailureContext(Nil, None, earlier),
        SiliconFailureContext(Nil, None, Some("(incomplete (theory arithmetic))"))
      )
      val rendered = ResultJson.render("verification_failure", "1.1", Nil, Nil, Seq(error), 1)
        .fields("errors").asInstanceOf[JsArray].elements.head.asJsObject.fields.get("reasonUnknown")
      assert(rendered == Some(JsString("(incomplete (theory arithmetic))")))
    }
  }

  // Silicon can report a missing permission without a query, and then holds the reason of an earlier one.
  test("leaves out the reason for an error that Silicon can report without asking Z3") {
    val access = ast.FieldAccess(ast.LocalVar("a", ast.Ref)(), ast.Field("v", ast.Int)())()
    val error = errors.AssertFailed(ast.Assert(ast.FalseLit()())(), reasons.InsufficientPermission(access))
    error.failureContexts = Seq(SiliconFailureContext(Nil, None, Some("(incomplete quantifiers)")))
    val json = ResultJson.render("verification_failure", "1.1", Nil, Nil, Seq(error), 1)
    assert(!json.fields("errors").asInstanceOf[JsArray].elements.head.asJsObject.fields.contains("reasonUnknown"))
  }

  test("renders an error without member, position, reason or counterexample as nulls") {
    val json = ResultJson.render("timeout", "1.1", Nil, Nil, Seq(TimeoutOccurred(1, "second(s)")), 1)
    assert(json.fields("errors") ==
      """[{"kind": "timeout.error", "reason": null, "member": null, "start": null, "end": null,
           "message": "Timeout occurred after 1 second(s)"}]""".parseJson)
  }
}
