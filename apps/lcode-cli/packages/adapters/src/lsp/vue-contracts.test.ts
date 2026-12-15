import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createLspManager } from "./index.js";
import { vueServer } from "./vue.js";

test("Vue document symbols distinguish public contracts, template consumers and local names", async (t) => {
  const cliRoot = fileURLToPath(new URL("../../../cli/", import.meta.url));
  const require = createRequire(join(cliRoot, "package.json"));
  const assets = new URL("../../../../../../scripts/vue-lsp/index.mjs", import.meta.url);
  const { stageVueServer } = await import(assets.href);
  const fixture = await mkdtemp(join(tmpdir(), "lcode-vue-contract-"));
  let active: ReturnType<typeof createLspManager> | undefined;
  t.after(async () => {
    await active?.close();
    await rm(fixture, { recursive: true, force: true, maxRetries: 3 });
  });
  const bundle = join(fixture, "language-servers");
  await cp(
    dirname(require.resolve("lcode-typescript-sdk/package.json")),
    join(bundle, "typescript"),
    { recursive: true },
  );
  await stageVueServer(bundle, cliRoot);
  const server = await vueServer(bundle);
  assert.ok(server);
  const workspaceRoot = join(fixture, "app");
  await mkdir(workspaceRoot);
  const manager = createLspManager([server]);
  active = manager;
  const files = {
    "Generic.vue": [
      '<script setup lang="ts" generic="T">',
      "interface Base { id: number }",
      "interface Props<T> extends Base { value: T }",
      "type Inputs<T> = Props<T> & { label?: string }",
      "defineProps<Inputs<T>>()",
      "type Cycle = Cycle & { save: [id: number] }",
      "defineEmits<Cycle>()",
      "</script>",
      '<template><component :is="selected" :label="title" /><component is="UserCard" :id="id" /></template>',
    ],
    "UserCard.vue": [
      '<script setup lang="ts">',
      "interface Props { /*昵称🌏*/ displayName?: string }",
      'const props = withDefaults(defineProps<Props>(), {displayName:"guest"})',
      'const emit = defineEmits<{ save: [id: number]; "update:title": [value: string] }>()',
      "defineSlots<{ header(): unknown }>()",
      "const model = defineModel<string>()",
      'const title = defineModel<string>("title")',
      "function focus() {}",
      "defineExpose({ focus })",
      'function example(){ defineProps(["ignored"]) }',
      "</script>",
    ],
    "Parent.vue": [
      '<template><section>🌏<UserCard :display-name="name" @save="submit" v-model="value" v-model:title="heading" :[field]="x">',
      '<template #header>标题</template></UserCard><input v-model="local" @input="edit"/></section></template>',
    ],
    "Options.vue": [
      "<script setup>",
      'defineProps(["first", "second"])',
      "defineEmits({ change: null })",
      "</script>",
    ],
    "Plain.vue": ['<script>function defineProps() {} defineProps(["fake"])</script>'],
    "Classic.vue": [
      "<script>",
      'import { defineComponent as component } from "vue"',
      'export default component({ props: ["title"], emits: {save: null}, expose: ["focus"] })',
      "</script>",
      '<template><user-card display-name="test" ref="card" class="wide" /></template>',
    ],
    "Bindings.vue": [
      '<script setup lang="ts">',
      'import { computed as derive, ref, reactive, watch } from "vue"',
      'import { storeToRefs } from "pinia"',
      'import { useRouter, onBeforeRouteLeave } from "vue-router"',
      "const count = ref(0), state = reactive({ text: '' })",
      "const double = derive(() => count.value * 2)",
      "const { user, count: total } = storeToRefs(store)",
      "const [first, , { nested: alias }] = values",
      "const router = useRouter()",
      "watch(count, update)",
      "onBeforeRouteLeave(check)",
      "function computed() {}",
      "computed()",
      "function nested() { ref(1) }",
      "</script>",
    ],
    "Typed.vue": [
      '<script setup lang="ts">',
      "type Events = { (event: 'accept' | 'cancel'): void }",
      "defineEmits<Events>()",
      "defineProps({ ready: Boolean, [key]: String })",
      "</script>",
    ],
  };
  for (const [file, lines] of Object.entries(files))
    await writeFile(join(workspaceRoot, file), lines.join("\r\n"));
  const symbols = async (filePath: string) => {
    const result = await manager.query({
      workspaceRoot,
      filePath,
      operation: "documentSymbol",
      position: { line: 0, character: 0 },
    });
    return new Map(result.locations?.map((item) => [item.name, item.range?.start]));
  };
  const child = await symbols("UserCard.vue");
  assert.deepEqual(child.get("prop.displayName"), {
    line: 2,
    character: files["UserCard.vue"][1]!.indexOf("displayName") + 1,
  });
  for (const name of [
    "props",
    "emit.save",
    "emit.update:title",
    "slot.header",
    "model.modelValue",
    "model.title",
    "expose.focus",
  ]) {
    assert.ok(child.has(name), name);
  }
  assert.ok(!child.has("prop.ignored"));
  const parent = await symbols("Parent.vue");
  assert.deepEqual(parent.get("UserCard.bind.display-name"), {
    line: 1,
    character: files["Parent.vue"][0]!.indexOf("display-name") + 1,
  });
  assert.deepEqual([...parent.keys()].sort(), [
    "UserCard.bind.display-name",
    "UserCard.model.modelValue",
    "UserCard.model.title",
    "UserCard.on.save",
    "UserCard.slot.header",
  ]);
  assert.deepEqual([...(await symbols("Options.vue")).keys()].sort(), [
    "emit.change",
    "prop.first",
    "prop.second",
  ]);
  assert.deepEqual([...(await symbols("Typed.vue")).keys()].sort(), [
    "Events",
    "emit.accept",
    "emit.cancel",
    "prop.ready",
  ]);
  assert.ok(!(await symbols("Plain.vue")).has("prop.fake"));
  assert.deepEqual([...(await symbols("Classic.vue")).keys()].sort(), [
    "emit.save",
    "expose.focus",
    "prop.title",
    "user-card.bind.display-name",
  ]);
  const bindings = await symbols("Bindings.vue");
  const generic = await symbols("Generic.vue");
  for (const name of [
    "prop.id",
    "prop.value",
    "prop.label",
    "dynamic.component",
    "UserCard.bind.id",
    "emit.save",
  ])
    assert.ok(generic.has(name), name);
  assert.deepEqual(generic.get("dynamic.component"), { line: 9, character: 27 });
  assert.equal(generic.has("component.bind.label"), false);
  assert.deepEqual(bindings.get("user"), { line: 7, character: 9 });
  assert.deepEqual(bindings.get("total"), { line: 7, character: 22 });
  assert.ok(bindings.has("first") && bindings.has("alias"));
  assert.deepEqual(bindings.get("vue.computed"), { line: 6, character: 16 });
  assert.deepEqual(bindings.get("vue.ref"), { line: 5, character: 15 });
  for (const name of [
    "double",
    "vue.reactive",
    "vue.watch",
    "pinia.storeToRefs",
    "router.useRouter",
    "router.onBeforeRouteLeave",
  ])
    assert.ok(bindings.has(name), name);

  // 用最小声明隔离缺依赖与源码类型错误，验证 Nuxt 生成声明和别名被 TS 工程读取。
  const page = [
    '<script setup lang="ts">',
    'import { storeToRefs } from "pinia"',
    'import { useRouter } from "vue-router"',
    'import { useAccount } from "~/stores/account"',
    "const account = storeToRefs(useAccount())",
    "const router = useRouter()",
    "const config = useRuntimeConfig()",
    "router.push(config.home)",
    "</script>",
    "<template>{{ account.name }}</template>",
  ];
  await mkdir(join(workspaceRoot, "stores"));
  await writeFile(
    join(workspaceRoot, "stores/account.ts"),
    'export function useAccount() { return {name:"test"} }',
  );
  await writeFile(join(workspaceRoot, "Page.vue"), page.join("\n"));
  const project = join(workspaceRoot, "tsconfig.json");
  await writeFile(
    project,
    JSON.stringify({
      compilerOptions: {
        strict: true,
        module: "ESNext",
        moduleResolution: "Bundler",
        paths: { "~/*": ["./*"] },
      },
      include: ["Page.vue", "stores/*.ts", ".nuxt/*.d.ts"],
    }),
  );
  manager.notifyFilesChanged?.([project], workspaceRoot);
  const query = (operation: "diagnostics" | "goToDefinition", line = 0, token = "") =>
    manager.query({
      workspaceRoot,
      filePath: "Page.vue",
      operation,
      position: { line, character: page[line]!.indexOf(token) },
    });
  const missing = await query("diagnostics");
  assert.ok(
    missing.diagnostics?.some((item) => item.message.includes("useRuntimeConfig")),
    JSON.stringify(missing),
  );
  assert.ok(missing.diagnostics?.some((item) => item.message.includes("pinia")));
  assert.ok(missing.diagnostics?.some((item) => item.message.includes("vue-router")));
  await mkdir(join(workspaceRoot, ".nuxt"));
  const types = join(workspaceRoot, ".nuxt/imports.d.ts");
  await writeFile(
    types,
    [
      "declare function useRuntimeConfig(): { home: string }",
      'declare module "pinia" { export function storeToRefs<T>(store:T):T }',
      'declare module "vue-router" { export function useRouter(): {push(path:string):void} }',
    ].join("\n"),
  );
  manager.notifyFilesChanged?.([types], workspaceRoot);
  const ready = await query("diagnostics");
  assert.deepEqual(
    ready.diagnostics?.filter((item) => item.severity === 1),
    [],
  );
  for (const [line, token, file] of [
    [4, "useAccount", "stores/account.ts"],
    [4, "storeToRefs", ".nuxt/imports.d.ts"],
    [5, "useRouter", ".nuxt/imports.d.ts"],
    [6, "useRuntimeConfig", ".nuxt/imports.d.ts"],
  ] as const) {
    const result = await query("goToDefinition", line, token);
    assert.ok(
      result.locations?.some((item) => item.file_path === file),
      JSON.stringify(result),
    );
  }
});
