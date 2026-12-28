package viperts.runner

import spray.json._
import viper.silicon.interfaces.SiliconFailureContext
import viper.silver.ast.{AbstractSourcePosition, HasLineColumn}
import viper.silver.verifier.{AbstractError, Failure, Success, TimeoutOccurred, VerificationError, VerificationResult}

object ResultJson {

  // Silicon also returns its own crashes and consistency errors as failures, so the class of each error decides.
  def outcome(result: VerificationResult): String = result match {
    case Success => "success"
    case Failure(errors) =>
      val known = (e: AbstractError) =>
        e.isInstanceOf[VerificationError] || e.isInstanceOf[TimeoutOccurred] || isOutOfMemory(e)
      if (errors.isEmpty || !errors.forall(known)) "internal_error"
      else if (errors.exists(isOutOfMemory)) "out_of_memory"
      else if (errors.exists(_.isInstanceOf[TimeoutOccurred])) "timeout"
      else "verification_failure"
  }

  def render(outcome: String, siliconVersion: String, options: Seq[String], checkedMembers: Seq[String],
             errors: Seq[AbstractError], elapsedMs: Long): JsObject =
    JsObject(
      "schemaVersion" -> JsNumber(1),
      "outcome" -> JsString(outcome),
      "siliconVersion" -> JsString(siliconVersion),
      "options" -> strings(options),
      "checkedMembers" -> strings(checkedMembers),
      "errors" -> JsArray(errors.map(error).toVector),
      "elapsedMs" -> JsNumber(elapsedMs)
    )

  private def strings(values: Seq[String]): JsArray = JsArray(values.map(JsString(_)).toVector)

  // Silicon keeps the reason of its last query in one variable. These are the kinds of error whose failed check is
  // always that query. A missing permission, for one, can be reported without a query, and then the variable holds
  // the reason of an earlier error, even of an earlier method. Review the list when Silicon is updated.
  private val reportedAfterOwnQuery = Set("assertion.false", "division.by.zero")

  // With --reportReasonUnknown: why Z3 answered neither yes nor no.
  private def reasonUnknown(e: AbstractError): Option[String] = e match {
    case v: VerificationError if reportedAfterOwnQuery(v.reason.id) =>
      v.failureContexts.collect { case c: SiliconFailureContext => c.reasonUnknown.flatMap(Option(_)) }.flatten.headOption
    case _ => None
  }

  private def error(e: AbstractError): JsObject = {
    val (kind, reason, message, counterexample) = e match {
      case v: VerificationError =>
        (v.id, JsString(v.reason.id), v.readableMessage(false, false),
          v.failureContexts.flatMap(_.counterExample).headOption)
      case other => (other.fullId, JsNull, other.readableMessage, None)
    }
    val (start, end) = e.pos match {
      case p: AbstractSourcePosition => (position(p.start), p.end.fold[JsValue](JsNull)(position))
      case p: HasLineColumn => (position(p), JsNull)
      case _ => (JsNull, JsNull)
    }
    val fields = Map(
      "kind" -> JsString(kind),
      "reason" -> reason,
      "member" -> e.scope.fold[JsValue](JsNull)(m => JsString(m.name)),
      "start" -> start,
      "end" -> end,
      "message" -> JsString(message)
    )
    JsObject(fields ++ counterexample.map(c =>
      "counterexample" -> JsObject(c.model.entries.map { case (name, value) => name -> JsString(value.toString) })) ++
      reasonUnknown(e).map(text => "reasonUnknown" -> JsString(text)))
  }

  private def position(p: HasLineColumn): JsValue =
    JsObject("line" -> JsNumber(p.line), "column" -> JsNumber(p.column))

  // Z3 at its own memory limit and a killed Z3 share the error ID; only the message differs.
  private def isOutOfMemory(e: AbstractError): Boolean =
    // In the check of `assert false`, Silicon meets the text as an exception that it did not expect.
    (e.fullId == "prover.interaction.failed" || e.fullId == "exceptional.error") &&
      e.readableMessage.contains("(error \"out of memory\")")
}
