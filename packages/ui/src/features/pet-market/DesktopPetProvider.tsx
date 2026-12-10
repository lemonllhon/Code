import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { usePlatform } from "@/shared/hooks/usePlatform.js";
import { DesktopPetSurface } from "./DesktopPetSurface.js";

type PetTarget = NonNullable<ComponentProps<typeof DesktopPetSurface>["target"]>;
const DesktopPetContext = createContext<{
  id: string;
  publish(target: PetTarget): () => void;
} | null>(null);

export function DesktopPetProvider({ children }: { children: ReactNode }) {
  const platform = usePlatform();
  if (!platform.openQuickConversationWindow || !platform.registerQuickConversationTarget)
    return children;
  return <DesktopPetOwner>{children}</DesktopPetOwner>;
}

function DesktopPetOwner({ children }: { children: ReactNode }) {
  const [id] = useState(() => crypto.randomUUID());
  const [target, setTarget] = useState<PetTarget | null>(null);
  const publish = useCallback((next: PetTarget) => {
    setTarget(next);
    return () => setTarget((current) => (current === next ? null : current));
  }, []);
  const owner = useMemo(() => ({ id, publish }), [id, publish]);
  return (
    <DesktopPetContext value={owner}>
      {children}
      <DesktopPetSurface id={id} target={target} />
    </DesktopPetContext>
  );
}

export function useDesktopPetOwner() {
  return useContext(DesktopPetContext);
}

export function useDesktopPetTarget(target: PetTarget | null) {
  const owner = useDesktopPetOwner();
  // 分屏或项目可以在同一次提交卸载旧 pane、挂载新 pane；桌宠的 portal 由外层持有。
  useLayoutEffect(() => (target ? owner?.publish(target) : undefined), [owner, target]);
}
