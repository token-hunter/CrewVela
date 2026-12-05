// Keys correspond to the bundled language marks in assets/code-languages.
const extensionsByLanguage = {
  python: "py pyi pyw pyx pxd",
  typescript: "ts tsx mts cts",
  javascript: "js jsx mjs cjs",
  c: "c h",
  cplusplus: "cc cpp cxx hh hpp hxx ipp inl tpp ixx cppm",
  csharp: "cs csx",
  fsharp: "fs fsi fsx",
  objectivec: "m mm",
  rust: "rs",
  go: "go",
  java: "java",
  kotlin: "kt kts",
  scala: "scala sc",
  groovy: "groovy gvy gradle",
  swift: "swift",
  ruby: "rb rake gemspec",
  php: "php phtml inc",
  perl: "pl pm pod",
  lua: "lua luau",
  r: "r rmd",
  julia: "jl",
  dart: "dart",
  elixir: "ex exs heex",
  erlang: "erl hrl escript",
  haskell: "hs lhs",
  clojure: "clj cljs cljc edn",
  zig: "zig zon",
  nim: "nim nims nimble",
  ocaml: "ml mli mll mly",
  gleam: "gleam",
  crystal: "cr",
  solidity: "sol",
  bash: "sh bash",
  powershell: "ps1 psm1 psd1",
  fish: "fish",
  zsh: "zsh",
  html5: "html htm xhtml",
  css3: "css",
  sass: "scss sass",
  less: "less",
  vuejs: "vue",
  svelte: "svelte",
  json: "json jsonc jsonl",
  yaml: "yml yaml",
  toml: "toml",
  xml: "xml xsl xslt xsd xaml",
  docker: "dockerfile containerfile",
  cmake: "cmake",
  graphql: "graphql gql graphqls",
  fortran: "f for f77 f90 f95 f03 f08",
  prolog: "pro prolog",
  visualbasic: "vb vbs bas cls frm",
  nixos: "nix",
  haxe: "hx",
  verilog: "v vh sv svh",
  wasm: "wat wast",
  terraform: "tf tfvars",
  coffeescript: "coffee litcoffee",
  arduino: "ino pde",
  generic: "asm s bat cmd sql pas pp d di vhd vhdl cob cbl ada adb ads lisp lsp el scm rkt racket proto thrift vala vapi sml sig m4 mk make ini",
} as const;

type CodeFileLanguage = keyof typeof extensionsByLanguage;

const languagesByExtension = new Map<string, CodeFileLanguage>();
for (const language of Object.keys(extensionsByLanguage) as CodeFileLanguage[]) {
  for (const extension of extensionsByLanguage[language].split(" ")) languagesByExtension.set(extension, language);
}

const languagesByName = new Map<string, CodeFileLanguage>([
  ["dockerfile", "docker"], ["containerfile", "docker"], ["cmakelists.txt", "cmake"],
  ["makefile", "generic"], ["gnumakefile", "generic"], ["rakefile", "ruby"], ["gemfile", "ruby"],
  [".bashrc", "bash"], [".bash_profile", "bash"], [".zshrc", "zsh"], [".zprofile", "zsh"],
]);

export function codeFileLanguage(path: string): CodeFileLanguage | undefined {
  const name = path.split(/[\\/]/).pop()?.toLowerCase() ?? "";
  const extension = /\.([a-z0-9]+)$/.exec(name)?.[1] ?? "";
  return languagesByName.get(name) ?? languagesByExtension.get(extension);
}
