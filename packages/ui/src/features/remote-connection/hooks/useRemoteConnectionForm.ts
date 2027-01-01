import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  DockerContainerInfo,
  RemoteTarget,
  SSHConfigAliasOption,
  WSLDistro,
} from "@lcode/shared";
import { usePlatform } from "@/shared/hooks/usePlatform.js";
import { useSshConnectionDraft } from "./useSshConnectionDraft.js";
import {
  loadRemoteConnectionDockerOptions,
  resolveDockerContainerSelectionAfterRefresh,
} from "@/features/remote-connection/model/remoteConnectionDockerOptions.js";

type RemoteKind = RemoteTarget["kind"];
export type { SSHAuthMethod } from "./useSshConnectionDraft.js";
export type { SshProxySelection } from "../model/sshProxyMode.js";

function buildAvailableKinds(options: { isWindowsDesktop: boolean }): RemoteKind[] {
  const kinds: RemoteKind[] = ["ssh"];
  // 远程连接入口里 WSL 和 SSH 同属主机类连接。
  // Windows 下先放 WSL 再放 Docker，避免 WSL 被 Docker 隔开后在选择页显得离 SSH 很远。
  if (options.isWindowsDesktop) {
    kinds.push("wsl");
  }
  // Docker入口之前完全依赖预探测结果决定是否展示。
  // 当探测能力暂时不可用、或用户还没切到 Docker 时，入口会直接消失，
  // 用户甚至不知道这里支持 Docker 连接。改为始终展示入口，切换后再懒加载探测结果。
  kinds.push("docker");
  return kinds;
}

export function useRemoteConnectionForm({
  active,
  isWindowsDesktop,
  preferredKind,
  preferredWslDistro,
  preferredTarget,
}: {
  active: boolean;
  isWindowsDesktop: boolean;
  preferredKind?: RemoteKind;
  preferredWslDistro?: string;
  preferredTarget?: RemoteTarget;
}) {
  const platform = usePlatform();
  const [kind, setKind] = useState<RemoteKind>("ssh");
  const { resetSshDraft, ...sshDraft } = useSshConnectionDraft(
    !!platform.supportsSshCloudflareAccess,
  );
  const { selectedSshConfigAlias, clearSelectedSshConfigAlias } = sshDraft;
  const [wslDistro, setWslDistro] = useState("");
  const [wslUser, setWslUser] = useState("");
  const [dockerContainer, setDockerContainer] = useState("");
  const [manualDockerContainer, setManualDockerContainer] = useState("");
  const [sshConfigAliases, setSshConfigAliases] = useState<SSHConfigAliasOption[]>([]);
  const [sshConfigAliasesLoading, setSshConfigAliasesLoading] = useState(false);
  const [sshConfigAliasesLoaded, setSshConfigAliasesLoaded] = useState(false);
  const [sshConfigAliasesError, setSshConfigAliasesError] = useState("");
  const [dockerAvailable, setDockerAvailable] = useState<boolean | null>(null);
  const [wslDistros, setWslDistros] = useState<WSLDistro[]>([]);
  const [dockerContainers, setDockerContainers] = useState<DockerContainerInfo[]>([]);
  const [wslOptionsLoading, setWslOptionsLoading] = useState(false);
  const [wslOptionsLoaded, setWslOptionsLoaded] = useState(false);
  const [wslOptionsError, setWslOptionsError] = useState("");
  const [dockerOptionsLoading, setDockerOptionsLoading] = useState(false);
  const [dockerOptionsLoaded, setDockerOptionsLoaded] = useState(false);
  const [dockerOptionsError, setDockerOptionsError] = useState("");
  const dockerOptionsActiveLoadIdRef = useRef(0);
  const dockerOptionsInFlightLoadIdRef = useRef<number | null>(null);
  const availableKinds = useMemo(
    () => buildAvailableKinds({ isWindowsDesktop }),
    [isWindowsDesktop],
  );

  useEffect(() => {
    if (availableKinds.includes(kind)) {
      return;
    }

    setKind(availableKinds[0] ?? "ssh");
  }, [availableKinds, kind]);

  useEffect(() => {
    dockerOptionsActiveLoadIdRef.current += 1;
    dockerOptionsInFlightLoadIdRef.current = null;

    if (!active) {
      // 常驻弹窗关闭时才清空各方式草稿，SSH、WSL、Docker 页签之间切换不丢输入。
      resetSshDraft();
      setKind("ssh");
      setWslDistro("");
      setWslUser("");
      setDockerContainer("");
      setManualDockerContainer("");
      return;
    }

    setSshConfigAliases([]);
    setSshConfigAliasesLoading(false);
    setSshConfigAliasesLoaded(false);
    setSshConfigAliasesError("");
    setWslOptionsLoaded(false);
    setWslOptionsLoading(false);
    setWslOptionsError("");
    setWslDistros([]);
    setDockerAvailable(null);
    setDockerOptionsLoaded(false);
    setDockerOptionsLoading(false);
    setDockerOptionsError("");
    setDockerContainers([]);
    if (preferredKind && availableKinds.includes(preferredKind)) {
      setKind(preferredKind);
    }
    if (preferredWslDistro !== undefined) {
      setWslDistro(preferredWslDistro);
    }
  }, [availableKinds, active, preferredKind, preferredWslDistro, resetSshDraft]);

  const refreshDockerContainers = useCallback(
    ({ clearContainersOnError = true }: { clearContainersOnError?: boolean } = {}) => {
      if (
        dockerOptionsInFlightLoadIdRef.current != null &&
        dockerOptionsInFlightLoadIdRef.current === dockerOptionsActiveLoadIdRef.current
      ) {
        return;
      }

      const loadId = dockerOptionsActiveLoadIdRef.current + 1;
      dockerOptionsActiveLoadIdRef.current = loadId;
      dockerOptionsInFlightLoadIdRef.current = loadId;
      setDockerOptionsLoading(true);
      setDockerOptionsError("");

      void (async () => {
        const result = await loadRemoteConnectionDockerOptions(platform);
        if (dockerOptionsActiveLoadIdRef.current !== loadId) {
          return;
        }

        setDockerAvailable(result.dockerAvailable);
        setDockerOptionsLoaded(true);
        setDockerOptionsError(result.error);

        if (!result.error) {
          setDockerContainers(result.dockerContainers);
          // 下拉刷新后旧容器可能已经停止。之前只更新列表不清空选中值，
          // 触发器仍会显示已不存在的容器；成功刷新后必须让选中值受最新运行中列表约束。
          setDockerContainer((currentContainer) =>
            resolveDockerContainerSelectionAfterRefresh({
              currentContainer,
              dockerContainers: result.dockerContainers,
            }),
          );
          return;
        }

        if (clearContainersOnError) {
          setDockerContainers(result.dockerContainers);
        }
      })().finally(() => {
        if (dockerOptionsInFlightLoadIdRef.current === loadId) {
          dockerOptionsInFlightLoadIdRef.current = null;
        }
        if (dockerOptionsActiveLoadIdRef.current === loadId) {
          setDockerOptionsLoading(false);
        }
      });
    },
    [platform],
  );

  useEffect(() => {
    if (!active || kind !== "ssh" || sshConfigAliasesLoaded) {
      return;
    }

    let cancelled = false;
    setSshConfigAliasesLoading(true);
    setSshConfigAliasesError("");

    void (async () => {
      try {
        const aliases = await platform.listSSHConfigAliases();
        if (cancelled) {
          return;
        }

        setSshConfigAliases(aliases);
        setSshConfigAliasesLoaded(true);
      } catch (runtimeError) {
        if (cancelled) {
          return;
        }

        setSshConfigAliases([]);
        setSshConfigAliasesLoaded(true);
        setSshConfigAliasesError(String(runtimeError));
      } finally {
        if (!cancelled) {
          setSshConfigAliasesLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [kind, active, platform, sshConfigAliasesLoaded]);

  useEffect(() => {
    // 编辑设备时别名会先于本机列表回填，加载中或读取失败的空列表不能清除已保存的选择。
    if (!selectedSshConfigAlias || !sshConfigAliasesLoaded || sshConfigAliasesError) {
      return;
    }

    if (sshConfigAliases.some((option) => option.alias === selectedSshConfigAlias)) {
      return;
    }

    clearSelectedSshConfigAlias();
  }, [
    clearSelectedSshConfigAlias,
    selectedSshConfigAlias,
    sshConfigAliases,
    sshConfigAliasesLoaded,
    sshConfigAliasesError,
  ]);

  useEffect(() => {
    if (!active || kind !== "wsl" || !isWindowsDesktop || wslOptionsLoaded) {
      return;
    }

    let cancelled = false;
    setWslOptionsLoading(true);
    setWslOptionsError("");

    void (async () => {
      try {
        const nextWslDistros = await platform.listWSLDistros();
        if (cancelled) {
          return;
        }

        setWslDistros(nextWslDistros);
        setWslOptionsLoaded(true);
      } catch (runtimeError) {
        if (cancelled) {
          return;
        }

        setWslDistros([]);
        setWslOptionsLoaded(true);
        setWslOptionsError(String(runtimeError));
      } finally {
        if (!cancelled) {
          setWslOptionsLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [isWindowsDesktop, kind, active, platform, wslOptionsLoaded]);

  useEffect(() => {
    if (!active || kind !== "docker" || dockerOptionsLoaded) {
      return;
    }

    refreshDockerContainers({ clearContainersOnError: true });
  }, [dockerOptionsLoaded, kind, active, refreshDockerContainers]);

  const appliedPreferredTargetRef = useRef<RemoteTarget | null>(null);
  useEffect(() => {
    if (!active) {
      appliedPreferredTargetRef.current = null;
      return;
    }
    if (!preferredTarget || appliedPreferredTargetRef.current === preferredTarget) return;
    if (!availableKinds.includes(preferredTarget.kind)) return;
    appliedPreferredTargetRef.current = preferredTarget;
    setKind(preferredTarget.kind);
    if (preferredTarget.kind === "ssh") {
      resetSshDraft(preferredTarget);
    } else if (preferredTarget.kind === "wsl") {
      setWslDistro(preferredTarget.distro ?? "");
      setWslUser(preferredTarget.user ?? "");
    } else {
      setDockerContainer(preferredTarget.container);
      setManualDockerContainer(preferredTarget.container);
    }
  }, [active, preferredTarget, availableKinds, resetSshDraft]);

  return {
    kind,
    ...sshDraft,
    wslDistro,
    wslUser,
    dockerContainer,
    manualDockerContainer,
    sshConfigAliases,
    sshConfigAliasesLoading,
    sshConfigAliasesError,
    dockerAvailable,
    wslDistros,
    dockerContainers,
    availableKinds,
    setKind,
    setWslDistro,
    setWslUser,
    setDockerContainer,
    setManualDockerContainer,
    // Docker 容器列表是运行态数据，之前只在进入 Docker 页时拉一次。
    // 下拉每次打开都通过这个回调按需刷新，避免用户看到已过期的容器列表。
    refreshDockerContainers: () => refreshDockerContainers({ clearContainersOnError: false }),
    currentRuntimeOptionsLoading:
      kind === "wsl" ? wslOptionsLoading : kind === "docker" ? dockerOptionsLoading : false,
    currentRuntimeOptionsError:
      kind === "wsl" ? wslOptionsError : kind === "docker" ? dockerOptionsError : "",
  };
}
