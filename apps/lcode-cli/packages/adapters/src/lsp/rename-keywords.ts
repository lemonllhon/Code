const words = (list: string): ReadonlySet<string> => new Set(list.split(" "));

const PYTHON_HARD_KEYWORDS = words(
  "False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield",
);

const GO_KEYWORDS = words(
  "break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var",
);

const RUST_KEYWORDS = words(
  "Self abstract as async await become box break const continue crate do dyn else enum extern false final fn for if impl in let loop macro match mod move mut override priv pub ref return self static struct super trait true try type typeof unsafe unsized use virtual where while yield",
);

const JAVA_KEYWORDS = words(
  "_ abstract assert boolean break byte case catch char class const continue default do double else enum extends false final finally float for goto if implements import instanceof int interface long native new null package private protected public return short static strictfp super switch synchronized this throw throws transient true try void volatile while",
);

const CPP_KEYWORDS = words(
  "alignas alignof auto bool break case catch char char8_t char16_t char32_t class co_await co_return co_yield const const_cast consteval constexpr constinit continue decltype default delete do double dynamic_cast else enum explicit export extern false float for friend goto if inline int long mutable namespace new noexcept nullptr operator private protected public register reinterpret_cast requires return short signed sizeof static static_assert static_cast struct switch template this thread_local throw true try typedef typeid typename union unsigned using virtual void volatile wchar_t while",
);

const CSHARP_KEYWORDS = words(
  "abstract as base bool break byte case catch char checked class const continue decimal default delegate do double else enum event explicit extern false finally fixed float for foreach goto if implicit in int interface internal is lock long namespace new null object operator out override params private protected public readonly ref return sbyte sealed short sizeof stackalloc static string struct switch this throw true try typeof uint ulong unchecked unsafe ushort using virtual void volatile while",
);

const DART_KEYWORDS = words(
  "assert break case catch class const continue default do else enum extends false final finally for if in is new null rethrow return super switch this throw true try var void while with",
);

export const TS_DECLARATION_CONFLICT_CODES = new Set([
  1100, 1117, 1212, 1213, 1214, 1215, 2300, 2323, 2368, 2393, 2414, 2427, 2431, 2437, 2438, 2440,
  2451, 2457, 2484, 2567, 2687, 2693, 2699, 2717,
]);

export function hardKeywordsForExt(ext: string): ReadonlySet<string> | undefined {
  if (ext === ".py" || ext === ".pyi") return PYTHON_HARD_KEYWORDS;
  if (ext === ".go") return GO_KEYWORDS;
  if (ext === ".rs") return RUST_KEYWORDS;
  if (ext === ".java") return JAVA_KEYWORDS;
  if (ext === ".cs") return CSHARP_KEYWORDS;
  if (ext === ".dart") return DART_KEYWORDS;
  if (/^\.(?:c|h|cc|cpp|cxx|hh|hpp|hxx)$/iu.test(ext)) return CPP_KEYWORDS;
  return undefined;
}
