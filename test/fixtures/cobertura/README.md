# Cobertura fixture provenance

These reports and the C# tree are **schema-derived, not produced by a native Coverlet run**.
No `dotnet` or cached Coverlet package was available on the ASG-0010 host.
They follow Coverlet's [CoberturaReporter](https://github.com/coverlet-coverage/coverlet/blob/master/src/coverlet.core/Reporters/CoberturaReporter.cs):
root integer totals, source roots, package/classes, class-level lines, duplicate method-level
lines, and `branch="True"` with `condition-coverage="NN% (covered/total)"`.

`full.xml` measures four distinct source lines and two covered branch outcomes.
`partial.xml` measures the same inventory with two covered lines and one covered outcome.
The nested `src/App` project has generated `bin` and `obj` AssemblyInfo sources that must
not enter the inventory. `src/bin/Kept.cs` has no sibling project and must stay in scope.

Run the reports with the copied `app` directory as the working directory and `src` as
`source_directory`. Native qualification against a real Coverlet report remains with
`gaulatti/pressbox#4`; these fixtures do not establish native producer compatibility.
