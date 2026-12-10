import { useState } from "react";
import { createRoot } from "react-dom/client";
import { TextSuggestions } from "@/components/ui/text-suggestions.js";
import { PromptSelect } from "@/features/settings/prompts-memory/PromptSelect.js";
import "@lcode/ui/styles.css";

const options = [
  { value: "", label: "Default" },
  { value: "topic", label: "Topic" },
];

function Example() {
  const [disabled, setDisabled] = useState(false);
  const [choice, setChoice] = useState("");
  const [text, setText] = useState("");
  Object.assign(globalThis, { setChoosersDisabled: setDisabled });
  return (
    <div className="space-y-2 bg-background p-4 text-foreground">
      <PromptSelect
        label="Prompt field"
        disabled={disabled}
        value={choice}
        options={options}
        onChange={setChoice}
      />
      <TextSuggestions
        label="Branch ref"
        disabled={disabled}
        value={text}
        onChange={setText}
        buttonLabel="Choose ref"
        searchLabel="Search refs"
        emptyLabel="No matching refs"
        groups={[{ options: [{ value: "main" }, { value: "topic" }] }]}
      />
      <output data-testid="choice">{choice || "default"}</output>
      <output data-testid="text">{text}</output>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<Example />);
