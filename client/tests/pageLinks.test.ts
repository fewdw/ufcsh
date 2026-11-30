import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import ts from "typescript";

// TypeScript lets null into a template literal, so `/fights/${row.fight_id}`
// for a bout with no page here (a Contender Series bout, say) linked to
// /fights/null. Such a row must check its id and show plain text instead.
test("no page address is built from an id that can be missing", () => {
  const client = fileURLToPath(new URL("..", import.meta.url));
  const config = ts.readConfigFile(path.join(client, "tsconfig.app.json"), ts.sys.readFile);
  const { fileNames, options } = ts.parseJsonConfigFileContent(config.config, ts.sys, client);
  const program = ts.createProgram(fileNames, options);
  const checker = program.getTypeChecker();
  const missing = ts.TypeFlags.Null | ts.TypeFlags.Undefined;
  const bad: string[] = [];
  let checked = 0;
  for (const file of program.getSourceFiles()) {
    if (!file.fileName.startsWith(path.join(client, "src"))) continue;
    const visit = (node: ts.Node): void => {
      if (ts.isTemplateExpression(node)) {
        let before = node.head.text;
        for (const { expression, literal } of node.templateSpans) {
          if (/\/(fights|fighters|events|judges|referees|venues|locations)\/$/.test(before)) {
            checked++;
            const type = checker.getTypeAtLocation(expression);
            if ((type.isUnion() ? type.types : [type]).some(part => part.flags & missing)) {
              const { line } = file.getLineAndCharacterOfPosition(expression.getStart());
              bad.push(`${path.relative(client, file.fileName)}:${line + 1} ${node.getText()}`);
            }
          }
          before = literal.text;
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  assert.ok(checked > 50, `only ${checked} addresses were found to check`);
  assert.deepEqual(bad, []);
});
