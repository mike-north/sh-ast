/** The published root declaration describes syntax capabilities without analysis aliases. */
import { expectError, expectNotAssignable, expectType } from 'tsd';
import * as syntax from 'sh-ast';

expectNotAssignable<keyof typeof syntax>('ShAnalyzeMaxDepthError');
expectNotAssignable<keyof typeof syntax>('ShAnalyzeInvalidWrapperSpecError');
expectNotAssignable<keyof typeof syntax>('resolveWord');
expectNotAssignable<keyof typeof syntax>('resolveArgv0');
expectNotAssignable<keyof typeof syntax>('enumerateCommands');

declare const declaration: syntax.FuncDecl;
expectType<syntax.Lit | null>(declaration.Name);
expectType<(syntax.Lit | null)[] | null>(declaration.Names);
expectType<(syntax.Word | null)[] | null>(declaration.NameWords);
const sourceWord = declaration.NameWords?.[0];
if (sourceWord) {
  expectNotAssignable<syntax.Lit>(sourceWord);
  expectError(sourceWord.Value);
}
