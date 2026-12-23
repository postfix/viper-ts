// Silicon is the pinned submodule in ./silicon; it brings its own Silver submodule.
lazy val silicon = ProjectRef(file("silicon"), "silicon")

ThisBuild / scalaVersion := "2.13.18"

// toolchain.lock.json pins the SHA-256 of the JAR, so a build must not depend on the computer or the checkout.
// sbt-assembly stores each fixed entry time shifted by the time zone of the build.
val utcTimes = java.util.TimeZone.setDefault(java.util.TimeZone.getTimeZone("UTC"))
// Another Java version compiles some classes to other bytes.
val jarJava = "21.0.13.1"

lazy val runner = (project in file("."))
  .dependsOn(silicon)
  .settings(
    name := "viper-ts-runner",
    version := "0.1.0",
    scalacOptions ++= Seq("-deprecation", "-unchecked", "-feature"),
    libraryDependencies += "io.spray" %% "spray-json" % "1.3.6",
    libraryDependencies += "org.scalatest" %% "scalatest" % "3.1.2" % Test,
    // The JAR is downloaded on its own, so it carries the notices and the runner's own MPL source.
    Compile / resourceGenerators += Def.task {
      val root = baseDirectory.value.getParentFile
      val runnerSource = "runner/src/main/scala/viperts/runner/SiliconRun.scala"
      // A library without its license in the JAR, or with other bytes, must not get through unnoticed.
      val licenses = root / "runner" / "licenses"
      val rows = IO.readLines(licenses / "LIBRARIES").filterNot(_.startsWith("#")).map(_.split('|').map(_.trim))
      val listed = rows.map(_.head).toSet
      val jars = (Runtime / externalDependencyClasspath).value.map(_.data)
      val used = jars.map(_.getName).toSet
      val pinned = rows.map(row => row.head -> row(4)).toMap
      val changed = jars.filter { jar =>
        val hash = java.security.MessageDigest.getInstance("SHA-256").digest(IO.readBytes(jar))
        pinned.get(jar.getName).exists(_ != hash.map("%02x".format(_)).mkString)
      }
      if (changed.nonEmpty) sys.error(
        s"runner/licenses/LIBRARIES: the SHA-256 differs for ${changed.mkString(", ")}")
      val absent = rows.flatMap(_(2).split(' ')).distinct.filterNot(name => (licenses / name).isFile)
      if (listed != used || absent.nonEmpty) sys.error(
        s"runner/licenses/LIBRARIES: not listed ${used -- listed}, not used ${listed -- used}, texts missing $absent")
      val texts = IO.listFiles(licenses).map(file => "runner/licenses/" + file.getName).sorted
      val copies = (Seq("NOTICE", "LICENSE", "runner/LICENSE", runnerSource) ++ texts)
        .map(path => root / path -> (Compile / resourceManaged).value / "viper-ts" / path)
      IO.copy(copies)
      copies.map(_._2)
    }.taskValue,
    // Another Java or another state of the Silicon checkout would give another JAR than the pinned one.
    assembly := assembly.dependsOn(Def.task {
      val java = sys.props("java.version")
      if (java != jarJava) sys.error(s"the runner JAR is built with Java $jarJava only, not with $java")
      // Silicon writes the commit and branch of its checkout into the JAR.
      val lock = IO.read(baseDirectory.value.getParentFile / "toolchain.lock.json")
      val commit = "\"silicon\": \"([0-9a-f]{8})".r.findFirstMatchIn(lock).map(_.group(1))
        .getOrElse(sys.error("toolchain.lock.json: no silicon commit"))
      val info = (silicon / Compile / buildInfo).value.map(IO.read(_)).mkString
      for (line <- Seq(s"""gitRevision: String = "$commit"""", """gitBranch: String = "(detached)""""))
        if (!info.contains(line)) sys.error(
          s"runner/silicon must be an unchanged, detached checkout of $commit (its BuildInfo lacks: $line)")
    }).value,
    assembly / mainClass := Some("viperts.runner.Main"),
    assembly / assemblyJarName := "viper-ts-runner.jar",
    // Silicon needs the deep stack; MainTest needs the test classpath in java.class.path.
    Test / fork := true,
    Test / parallelExecution := false,
    Test / javaOptions ++= Seq("-Xss128m", "-XX:-UsePerfData") ++ sys.env.get("TMPDIR").map("-Djava.io.tmpdir=" + _),
    assembly / test := {},
    assembly / assemblyMergeStrategy := {
      // The default renames files called LICENSE or NOTICE, and NOTICE refers to them by name.
      case path if path.startsWith("viper-ts/") => MergeStrategy.first
      case "dafny_axioms/LICENSE.txt" => MergeStrategy.first
      case path if path.endsWith("module-info.class") => MergeStrategy.discard
      // Silicon's logging set-up writes to standard output; the runner turns logging off itself.
      case "logback.xml" | "logback-test.xml" => MergeStrategy.discard
      case path => (assembly / assemblyMergeStrategy).value(path)
    }
  )
