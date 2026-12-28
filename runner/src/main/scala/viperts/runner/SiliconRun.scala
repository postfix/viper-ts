// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.
//
// Copyright (c) 2011-2020 ETH Zurich.
//
// Adapted from Gobra, src/main/scala/viper/gobra/backend/Silicon.scala,
// commit baa53cceb32035d0edf36bad9f132a92a16d8d06. Changes for Viper-TS:
// reads a .vpr file, collects the checked members that have a body, keeps every error.

package viperts.runner

import java.util.concurrent.ConcurrentLinkedQueue

import scala.jdk.CollectionConverters._
import scala.util.control.NonFatal

import viper.silicon.{Silicon, SiliconFrontend}
import viper.silicon.reporting.SiliconException
import viper.silver.ast
import viper.silver.frontend.{ViperAstProvider, ViperFrontendAPI}
import viper.silver.logger.ViperStdOutLogger
import viper.silver.reporter.{Entity, EntityFailureMessage, EntitySuccessMessage, Message, NoopReporter, Reporter}
import viper.silver.verifier._

/** A failure of the runner or of a tool that Silver and Silicon do not describe themselves. */
final case class RunnerError(readableMessage: String) extends AbstractError {
  def pos: ast.Position = ast.NoPosition
  def fullId = "runner.error"
}

object SiliconRun {
  final case class Report(outcome: String, checkedMembers: Seq[String], errors: Seq[AbstractError])

  private val StopTimeoutMs = 5000L

  private def silent = ViperStdOutLogger("viperts", "OFF").get

  /** Calls `write` once with the result, before Silicon is stopped, so that a slow stop loses nothing. */
  def apply(input: String, options: Seq[String])(write: Report => Unit): Unit = {
    val provider = new ViperAstProvider(NoopReporter, silent, disablePlugins = true)
    provider.execute(Seq(input))
    provider.result match {
      case Success => verify(provider.translationResult, options)(write)
      case Failure(errors) =>
        // Silver reports nothing at all for a file that it cannot read.
        val reported = if (errors.isEmpty) Seq(RunnerError(s"cannot read the input file $input")) else errors
        write(Report(inputOutcome(reported), Nil, reported))
    }
  }

  private def inputOutcome(errors: Seq[AbstractError]): String =
    if (errors.exists {
      case _: ParseError | _: TypecheckerError | _: ConsistencyError => true
      case _ => false
    }) "input_error"
    else "internal_error"

  private def verify(program: ast.Program, options: Seq[String])(write: Report => Unit): Unit = {
    val checked = new ConcurrentLinkedQueue[String]
    val reporter = new Reporter {
      val name = "viperts"
      def report(message: Message): Unit = message match {
        case m: EntitySuccessMessage => add(m.concerning)
        case m: EntityFailureMessage => add(m.concerning)
        case _ =>
      }

      // Silicon also reports success for a member without a body, whose postcondition it only assumes.
      private def add(member: Entity): Unit = member match {
        case m: ast.Method if m.body.isDefined => checked.add(m.name); ()
        case f: ast.Function if f.body.isDefined => checked.add(f.name); ()
        case _ =>
      }
    }
    // SiliconFrontendAPI, but with a logger that writes nothing.
    val api = new SiliconFrontend(reporter, silent) with ViperFrontendAPI
    var started = false
    try {
      val result =
        try {
          api.initialize(options)
          started = true
          api.verifier.asInstanceOf[Silicon].config.error match {
            case Some(problem) => Failure(Seq(RunnerError(problem)))
            case None => api.verify(program)
          }
        } catch {
          // A missing Z3 and a Z3 that fails during start-up throw instead of returning a Failure.
          case e: SiliconException => Failure(Seq(e.asViperError))
          case e: Throwable => Failure(Seq(RunnerError(e.toString)))
        }
      val errors = result match {
        case Failure(found) => found
        case Success => Nil
      }
      write(Report(ResultJson.outcome(result), checked.asScala.toSeq.distinct, errors))
    } finally {
      if (started) stopBounded(api.stop())
    }
  }

  private[runner] def stopBounded(stop: => Unit, timeoutMs: Long = StopTimeoutMs): Unit = {
    val stopper = new Thread(() => {
      try stop catch { case NonFatal(e) => e.printStackTrace() }
    }, "viperts-silicon-stop")
    stopper.setDaemon(true)
    stopper.start()
    try stopper.join(timeoutMs)
    catch {
      case _: InterruptedException => Thread.currentThread().interrupt()
    }
  }
}
