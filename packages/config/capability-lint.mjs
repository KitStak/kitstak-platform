import ts from 'typescript';

function propertyName(node) {
  if (!node) return undefined;
  if (ts.isComputedPropertyName(node)) node = node.expression;
  return ts.isIdentifier(node) || ts.isStringLiteralLike(node) ? node.text : undefined;
}

// Domain gates consume the shared resolver. The lower-level permission check has
// no knowledge of configured features or providers, even when imported under an alias.
export function capabilityViolation(node) {
  if (
    (ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isVariableDeclaration(node) ||
      ts.isPropertyAssignment(node) ||
      ts.isPropertyDeclaration(node)) &&
    ['canAccess', 'domainAccess'].includes(propertyName(node.name))
  )
    return 'Use the shared access check from @kitstak/capabilities';

  if (ts.isObjectLiteralExpression(node)) {
    for (const entry of node.properties) {
      if (!ts.isPropertyAssignment(entry) || !propertyName(entry.name)?.includes('.')) continue;
      const def = entry.initializer;
      if (!ts.isObjectLiteralExpression(def)) continue;
      const fields = new Set(def.properties.map((p) => propertyName(p.name)));
      if (fields.has('requires') && fields.has('mode')) return 'Define capabilities in @kitstak/capabilities';
    }
  }

  if (
    (ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require')) &&
      node.arguments[0]?.text === '@kitstak/permissions') ||
    (ts.isExternalModuleReference(node) && node.expression.text === '@kitstak/permissions')
  )
    return 'Import named permission helpers statically and use @kitstak/capabilities for access checks';

  if (
    (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
    node.moduleSpecifier?.text === '@kitstak/permissions'
  ) {
    const clause = ts.isImportDeclaration(node) ? node.importClause?.namedBindings : node.exportClause;
    if (
      clause?.elements?.some((item) => (item.propertyName ?? item.name).text === 'authorize') ||
      (clause && ts.isNamespaceImport(clause)) ||
      (ts.isExportDeclaration(node) && (!clause || ts.isNamespaceExport(clause)))
    )
      return 'Run permissions through @kitstak/capabilities';
  }
}
