package viperts.runner

import org.scalatest.Assertions.fail

object PinnedZ3 {
  // Failing, not cancelling: a cancelled test looks like a pass in CI.
  def path: String = sys.env.getOrElse("Z3_EXE", fail("Z3_EXE is not set: set it to the pinned Z3 4.13.3 binary"))
}
