import ts from 'typescript';

// A compatibility export may derive role labels from the Core templates. Never keep
// a second literal table, even when wrapped in Object.freeze or a type assertion.
export function permissionCopy(node) {
  if (!ts.isVariableDeclaration(node) || !ts.isIdentifier(node.name) || !node.initializer) return false;
  const name = node.name.text.replaceAll('_', '').toLowerCase();
  const sensitive =
    /(?:actionmin|rolepermissions|permissionsbyrole|rolerights|rightsbyrole|rolegrants|roletemplates|permissionmap|permissioncatalog)$/.test(
      name,
    );
  function inspect(value) {
    if (ts.isObjectLiteralExpression(value) && value.properties.length) {
      if (sensitive) return true;
      // Also catch renamed maps, e.g. { admin: ['item:write'], viewer: [] }.
      return value.properties.some(
        (p) =>
          ts.isPropertyAssignment(p) &&
          p.name &&
          (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) &&
          /^(owner|admin|member|viewer|guest|operator|manager|supervisor|editor)$/.test(p.name.text) &&
          ts.isArrayLiteralExpression(p.initializer) &&
          p.initializer.elements.some((e) => ts.isStringLiteral(e) && /^[a-z_]+[.:][a-z_]+/.test(e.text)),
      );
    }
    if (ts.isArrayLiteralExpression(value) && sensitive && value.elements.length) return true;
    if (ts.isAsExpression(value) || ts.isSatisfiesExpression(value) || ts.isParenthesizedExpression(value))
      return inspect(value.expression);
    if (
      ts.isCallExpression(value) &&
      ts.isPropertyAccessExpression(value.expression) &&
      ts.isIdentifier(value.expression.expression) &&
      value.expression.expression.text === 'Object' &&
      value.arguments[0]
    )
      return inspect(value.arguments[0]);
    return false;
  }
  return inspect(node.initializer);
}
