// Silicon is the pinned submodule in ./silicon; it brings its own Silver submodule.
lazy val silicon = ProjectRef(file("silicon"), "silicon")

ThisBuild / scalaVersion := "2.13.18"

lazy val runner = (project in file("."))
  .dependsOn(silicon)
  .settings(
    name := "viper-ts-runner",
    version := "0.1.0",
    scalacOptions ++= Seq("-deprecation", "-unchecked", "-feature"),
    libraryDependencies += "io.spray" %% "spray-json" % "1.3.6",
    libraryDependencies += "org.scalatest" %% "scalatest" % "3.1.2" % Test,
    assembly / mainClass := Some("viperts.runner.Main"),
    assembly / assemblyJarName := "viper-ts-runner.jar",
    assembly / test := {},
    assembly / assemblyMergeStrategy := {
      case path if path.endsWith("module-info.class") => MergeStrategy.discard
      // Silicon's logging set-up writes to standard output; the runner turns logging off itself.
      case "logback.xml" | "logback-test.xml" => MergeStrategy.discard
      case path => (assembly / assemblyMergeStrategy).value(path)
    }
  )
