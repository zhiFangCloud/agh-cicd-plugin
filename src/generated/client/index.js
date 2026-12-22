// packages/cicd-plugin/client/index.js
import React from "react";
import { Button, Dialog, SettingsInput, SettingsTextArea } from "@agnes/web-ui";
var h = React.createElement;
var DEPLOY_FAILURE_HINT = "\u5E38\u89C1\u539F\u56E0\uFF1A\u955C\u50CF\u62C9\u53D6\u51ED\u636E\u6216\u955C\u50CF\u540D\u9519\u8BEF\uFF08ImagePullBackOff / ErrImagePull\uFF09\u3001\u5BB9\u5668\u4EE5 root \u8FD0\u884C\u6216\u6CA1\u76D1\u542C $PORT\uFF08CreateContainerConfigError / CrashLoopBackOff\uFF09\u3001\u542F\u52A8\u592A\u6162\uFF08ReadinessTimeout\uFF09\u3002";
var EMPTY_RUNNER_FORM = {
  name: "",
  host: "",
  port: "22",
  username: "",
  authType: "key",
  privateKey: "",
  password: "",
  workdir: "/tmp/agh-runner",
  fingerprint: "",
  useJump: false,
  jumpHost: "",
  jumpPort: "22",
  jumpUsername: "",
  jumpAuthType: "key",
  jumpPrivateKey: "",
  jumpPassword: "",
  jumpFingerprint: ""
};
function runnerFormFromView(runner) {
  return {
    ...EMPTY_RUNNER_FORM,
    name: runner.name,
    host: runner.host,
    port: String(runner.port),
    username: runner.username,
    authType: runner.authType,
    workdir: runner.workdir,
    fingerprint: runner.fingerprint ?? "",
    useJump: Boolean(runner.jump),
    jumpHost: runner.jump?.host ?? "",
    jumpPort: String(runner.jump?.port ?? 22),
    jumpUsername: runner.jump?.username ?? "",
    jumpAuthType: runner.jump?.authType ?? "key",
    jumpFingerprint: runner.jump?.fingerprint ?? ""
  };
}
var strings = {
  en: {
    title: "CI/CD Projects",
    subtitle: "Each project builds and deploys as one combined action on local Docker, an SSH runner, or the DevOps platform.",
    loading: "Loading\u2026",
    failed: "Request failed",
    unknownHint: "Check the Host log and the platform status.",
    approve: "Waiting for approval on the Host Approvals page; this page continues automatically.",
    saved: "Saved",
    refresh: "Refresh",
    close: "Close",
    cancel: "Cancel",
    confirm: "Confirm",
    empty: "No CI/CD projects yet. New projects are created in this workspace.",
    addProject: "New CI/CD project",
    runners: "Runners",
    settings: "Connections",
    projectName: "Name",
    projectDescription: "Description (optional)",
    nameRule: "Use lowercase letters, digits and hyphens, 2\u201363 characters, starting and ending with a letter or digit.",
    nameReserved: "That name is reserved by the platform; pick another.",
    createProject: "Create project",
    projectCreated: "Project created",
    deleteProject: "Delete project",
    deleteWarn: "Deleting the project removes its registration, local working copy, local deployment, and any bound DevOps platform repository. This cannot be undone. Type the project name to confirm:",
    confirmName: "Project name",
    deleteMismatch: "The typed name does not match the project name.",
    deleteLocalOnly: "Remove local record only (keep platform repo)",
    deleteLocalOnlyWarn: "The platform repository could not be deleted (for example registry cleanup is unavailable). Removing only the local record keeps the platform repository and its running deployment; clean them up on the platform later.",
    localDir: "Local working copy",
    noDescription: "No description",
    delete: "Delete",
    editRunner: "Edit",
    localPlatform: "Local",
    runnerPlatform: "Runner",
    cloudPlatform: "DevOps platform",
    ready: "Ready",
    unavailable: "Unavailable",
    buildDeploy: "Build & deploy",
    runningBusy: "A run is already in progress",
    viewRun: "View run",
    stopRun: "Stop",
    stopDeploy: "Stop deployment",
    noRuns: "No runs yet",
    latestRun: "Latest run",
    expand: "Expand",
    collapse: "Collapse",
    runHistory: "Project runs",
    runHistoryHint: "Every build & deploy keeps its own record; open one to read only that run\u2019s logs.",
    noRunHistory: "No runs yet. Every build & deploy creates a record here.",
    viewLogs: "View logs",
    runCount: (count) => `${count} run${count === 1 ? "" : "s"}`,
    createdAt: "Created",
    finishedAt: "Finished",
    tabProjects: "Projects",
    tabRuns: "Run history",
    filterProject: "Project",
    filterPlatform: "Channel",
    filterState: "State",
    allOption: "All",
    noFilteredRuns: "No runs match the selected filters.",
    resetFilters: "Reset filters",
    configureLocal: "Set workspace directory",
    triggerLabel: "Triggered by",
    triggerPage: "Page",
    triggerAgent: "Agent conversation",
    triggerUnknown: "Unknown",
    stageBuild: "Build",
    stageTest: "Test",
    stageDeploy: "Deploy",
    stateQueued: "queued",
    stateRunning: "running",
    stateSucceeded: "succeeded",
    stateFailed: "failed",
    stateCancelled: "cancelled",
    deployRunning: "deployment running",
    deployStopped: "deployment stopped",
    deployFailed: "deployment failed",
    initLocal: "Initialize local workspace",
    initLocalHint: "Clones the bound platform repository (or creates a git repository) at the local path.",
    workspaceNotConfigured: "Set the CI/CD workspace directory before creating a project.",
    runnerSelect: "Runner",
    runnerSelectPlaceholder: "Choose a runner",
    runnerDirty: "Include uncommitted working tree changes",
    runnerNoDefault: "Choose a Runner for this project",
    cloudReplicas: "Replicas",
    cloudNote: "First cloud run auto-creates/link the same-name platform repository and pushes the current local HEAD before building and deploying.",
    cloudBindNote: "Bound platform repository",
    settingsLocal: "Set workspace directory",
    settingsLocalHint: "Projects live under <workspace>/repos/<name>; local deployments bind 127.0.0.1 in the port range.",
    workspaceRoot: "Workspace directory (absolute path)",
    portMin: "Port range start",
    portMax: "Port range end",
    saveLocal: "Save local settings",
    envLocal: "Local environment",
    envRunner: "SSH runners",
    dockerOk: (version) => `Docker ${version} is running`,
    dockerStopped: "Docker is installed but the engine is not running. Start Docker Desktop first.",
    dockerMissing: "Docker is not installed. Install Docker Desktop to use the local platform.",
    dockerInstall: "Docker Desktop download",
    runnerSummary: (total, verified) => `${total} configured \xB7 ${verified} fingerprint-verified`,
    runnerNone: "No SSH runner configured",
    manage: "Manage",
    configure: "Configure",
    projectListTitle: "CI/CD workspace",
    moreRuns: "Load more",
    platformAccess: "Platform access",
    addSshServer: "Add SSH server",
    projectCount: (n) => `${n} project${n === 1 ? "" : "s"}`,
    runnerPanelHint: "Credentials are stored by the plugin and never shown again. The first connection shows a SHA256 fingerprint to confirm before use.",
    runnerNew: "New runner",
    runnerName: "Name",
    runnerHost: "Host",
    runnerPort: "SSH port",
    runnerUser: "SSH user",
    runnerAuth: "Authentication",
    runnerAuthKey: "Private key",
    runnerAuthPassword: "Password",
    runnerPrivateKey: "Private key (PEM / OpenSSH)",
    runnerPassword: "SSH password",
    runnerWorkdir: "Remote base directory",
    runnerTest: "Test connection",
    runnerSave: "Save runner",
    runnerSaved: "Runner saved",
    runnerDelete: "Delete",
    runnerDeleteWarn: "Remove this runner configuration? Running containers are not stopped automatically.",
    runnerFingerprint: "Host key fingerprint",
    runnerUnverified: "Confirm this SHA256 fingerprint before using the runner. Verify it matches the host.",
    runnerConfirmFingerprint: "Trust fingerprint and save",
    runnerKeepSecret: "Leave blank to keep the saved credential",
    runnerTestOk: "SSH connected",
    runnerFingerprintMissing: "Host key fingerprint has not been confirmed",
    runnerJumpFingerprintMissing: "Jump host fingerprint has not been confirmed",
    runnerJmsHint: "JumpServer direct asset: Host = JumpServer address, Port = Koko port (usually 2222), SSH user = <jumpserver-user>@<asset-user>@<asset-ip>@<jumpserver-host>, and authenticate with the JumpServer account password or key.",
    jumpSection: "Jump host (optional)",
    jumpEnable: "Reach the runner through a jump host (ProxyJump)",
    jumpHost: "Jump host",
    jumpPort: "Jump SSH port",
    jumpUser: "Jump SSH user",
    jumpAuth: "Jump authentication",
    jumpPrivateKey: "Jump private key (PEM / OpenSSH)",
    jumpPassword: "Jump SSH password",
    jumpFingerprint: "Jump host key fingerprint",
    jumpVia: "via jump host",
    jumpHint: "Only for a regular SSH jump host that allows TCP forwarding (ProxyJump). JumpServer itself does not support ProxyJump: use the direct asset username format above instead.",
    runTitle: "Run details",
    runProject: "Project",
    runPlatform: "Platform",
    runState: "State",
    runStages: "Stages",
    runImage: "Image",
    runCommit: "Commit",
    runRunner: "Runner",
    runEndpoint: "Endpoint",
    runError: "Error",
    runLogs: "Logs",
    refreshLogs: "Refresh logs",
    loadMore: "Load more",
    noLogs: "No logs yet.",
    stopConfirm: "Stop this run or deployment?",
    runModalHint: "Build and deploy run as one action; stopping cancels an in-flight run or removes a running deployment container.",
    logsLoading: "Loading logs\u2026",
    readyLabel: "Ready",
    notReadyLabel: "Not ready",
    stateLabel: "State",
    replicasLabel: "Replicas",
    buildAndDeployStarted: (runId) => `Build & deploy started: ${runId}`,
    stopped: "Stop requested",
    deployed: "Done",
    unnamedProject: "project"
  },
  "zh-CN": {
    title: "CI/CD \u9879\u76EE",
    subtitle: "\u6BCF\u4E2A\u9879\u76EE\u90FD\u53EF\u4EE5\u5728\u672C\u5730\u3001SSH Runner \u6216 DevOps \u5E73\u53F0\u4E0A\uFF0C\u4E00\u952E\u5B8C\u6210\u300C\u6784\u5EFA\u5E76\u90E8\u7F72\u300D\u3002",
    loading: "\u52A0\u8F7D\u4E2D\u2026",
    failed: "\u8BF7\u6C42\u5931\u8D25",
    unknownHint: "\u8BF7\u68C0\u67E5\u5BBF\u4E3B\u65E5\u5FD7\u4E0E\u5E73\u53F0\u72B6\u6001\u3002",
    approve: "\u9700\u8981\u5230\u5BBF\u4E3B\u5BA1\u6279\u9875\u70B9\u51FB\u5141\u8BB8\uFF0C\u672C\u9875\u4F1A\u81EA\u52A8\u7EE7\u7EED\u3002",
    saved: "\u5DF2\u4FDD\u5B58",
    refresh: "\u5237\u65B0",
    close: "\u5173\u95ED",
    cancel: "\u53D6\u6D88",
    confirm: "\u786E\u8BA4",
    empty: "还没有 CI/CD 项目。新建项目会放在此工作区。",
    addProject: "新建 CI/CD 项目",
    runners: "Runner \u7BA1\u7406",
    settings: "\u8FDE\u63A5\u8BBE\u7F6E",
    projectName: "\u9879\u76EE\u540D\u79F0",
    projectDescription: "\u63CF\u8FF0\uFF08\u53EF\u9009\uFF09",
    nameRule: "\u53EA\u5141\u8BB8\u5C0F\u5199\u5B57\u6BCD\u3001\u6570\u5B57\u548C\u8FDE\u5B57\u7B26\uFF0C\u957F\u5EA6 2~63\uFF0C\u9996\u5C3E\u5FC5\u987B\u662F\u5B57\u6BCD\u6216\u6570\u5B57\u3002",
    nameReserved: "\u8BE5\u540D\u79F0\u88AB\u5E73\u53F0\u4FDD\u7559\uFF0C\u8BF7\u6362\u4E00\u4E2A\u3002",
    createProject: "\u521B\u5EFA\u9879\u76EE",
    projectCreated: "\u9879\u76EE\u5DF2\u521B\u5EFA",
    deleteProject: "\u5220\u9664\u9879\u76EE",
    deleteWarn: "\u5220\u9664\u9879\u76EE\u4F1A\u79FB\u9664\u9879\u76EE\u767B\u8BB0\u3001\u672C\u5730\u5DE5\u4F5C\u76EE\u5F55\u3001\u672C\u5730\u90E8\u7F72\u5BB9\u5668\uFF0C\u4EE5\u53CA\u5DF2\u7ED1\u5B9A\u7684 DevOps \u5E73\u53F0\u4ED3\u5E93\uFF1B\u4E0D\u53EF\u6062\u590D\u3002\u8BF7\u8F93\u5165\u9879\u76EE\u540D\u79F0\u786E\u8BA4\uFF1A",
    confirmName: "\u8F93\u5165\u9879\u76EE\u540D\u79F0",
    deleteMismatch: "\u8F93\u5165\u7684\u9879\u76EE\u540D\u4E0E\u9879\u76EE\u540D\u79F0\u4E0D\u4E00\u81F4\u3002",
    deleteLocalOnly: "\u4EC5\u79FB\u9664\u672C\u5730\u9879\u76EE\u8BB0\u5F55\uFF08\u4FDD\u7559\u5E73\u53F0\u4ED3\u5E93\uFF09",
    deleteLocalOnlyWarn: "\u5E73\u53F0\u4ED3\u5E93\u5220\u9664\u672A\u5B8C\u6210\uFF08\u4F8B\u5982\u5E73\u53F0\u955C\u50CF\u6E05\u7406\u4E0D\u53EF\u7528\uFF09\u3002\u4EC5\u79FB\u9664\u672C\u5730\u9879\u76EE\u8BB0\u5F55\u4E0D\u4F1A\u5220\u9664\u5E73\u53F0\u4ED3\u5E93\u4E0E\u5176\u90E8\u7F72\uFF0C\u5E73\u53F0\u4E0A\u7684\u5E94\u7528\u53EF\u80FD\u7EE7\u7EED\u8FD0\u884C\uFF0C\u8BF7\u4E4B\u540E\u5728\u5E73\u53F0\u4FA7\u5904\u7406\u3002",
    localDir: "\u672C\u5730\u5DE5\u4F5C\u76EE\u5F55",
    noDescription: "\u6682\u65E0\u63CF\u8FF0",
    delete: "\u5220\u9664",
    editRunner: "\u7F16\u8F91",
    localPlatform: "\u672C\u5730",
    runnerPlatform: "Runner",
    cloudPlatform: "DevOps \u5E73\u53F0",
    ready: "\u53EF\u7528",
    unavailable: "\u4E0D\u53EF\u7528",
    buildDeploy: "\u6784\u5EFA\u5E76\u90E8\u7F72",
    runningBusy: "\u5DF2\u6709\u4EFB\u52A1\u8FD0\u884C\u4E2D",
    viewRun: "\u67E5\u770B\u8FD0\u884C",
    stopRun: "\u505C\u6B62",
    stopDeploy: "\u505C\u6B62\u90E8\u7F72",
    noRuns: "\u6682\u65E0\u8FD0\u884C\u8BB0\u5F55",
    latestRun: "\u6700\u8FD1\u8FD0\u884C",
    expand: "\u5C55\u5F00",
    collapse: "\u6536\u8D77",
    runHistory: "项目运行",
    runHistoryHint: "\u6BCF\u6B21\u6784\u5EFA\u5E76\u90E8\u7F72\u90FD\u4F1A\u4FDD\u7559\u4E00\u6761\u72EC\u7ACB\u8BB0\u5F55\uFF0C\u70B9\u5F00\u67D0\u6761\u8BB0\u5F55\u53EA\u4F1A\u67E5\u770B\u8BE5\u6B21\u8FD0\u884C\u7684\u65E5\u5FD7\u3002",
    noRunHistory: "\u8FD8\u6CA1\u6709\u8FD0\u884C\u8BB0\u5F55\u3002\u6BCF\u6B21\u6784\u5EFA\u5E76\u90E8\u7F72\u90FD\u4F1A\u5728\u8FD9\u91CC\u751F\u6210\u4E00\u6761\u8BB0\u5F55\u3002",
    viewLogs: "\u67E5\u770B\u65E5\u5FD7",
    runCount: (count) => `${count} \u6761\u8FD0\u884C`,
    createdAt: "\u521B\u5EFA\u65F6\u95F4",
    finishedAt: "\u5B8C\u6210\u65F6\u95F4",
    tabProjects: "\u9879\u76EE",
    tabRuns: "\u8FD0\u884C\u8BB0\u5F55",
    filterProject: "\u9879\u76EE",
    filterPlatform: "\u6E20\u9053",
    filterState: "\u72B6\u6001",
    allOption: "\u5168\u90E8",
    noFilteredRuns: "\u6CA1\u6709\u7B26\u5408\u7B5B\u9009\u6761\u4EF6\u7684\u8FD0\u884C\u8BB0\u5F55\u3002",
    resetFilters: "\u91CD\u7F6E\u7B5B\u9009",
    configureLocal: "设置工作区目录",
    triggerLabel: "\u89E6\u53D1\u65B9\u5F0F",
    triggerPage: "\u9875\u9762",
    triggerAgent: "Agent \u5BF9\u8BDD",
    triggerUnknown: "\u672A\u77E5",
    stageBuild: "\u6784\u5EFA",
    stageTest: "\u6D4B\u8BD5",
    stageDeploy: "\u90E8\u7F72",
    stateQueued: "\u6392\u961F\u4E2D",
    stateRunning: "\u8FD0\u884C\u4E2D",
    stateSucceeded: "\u6210\u529F",
    stateFailed: "\u5931\u8D25",
    stateCancelled: "\u5DF2\u53D6\u6D88",
    deployRunning: "\u90E8\u7F72\u8FD0\u884C\u4E2D",
    deployStopped: "\u90E8\u7F72\u5DF2\u505C\u6B62",
    deployFailed: "\u90E8\u7F72\u5931\u8D25",
    initLocal: "\u521D\u59CB\u5316\u672C\u5730\u5DE5\u4F5C\u533A",
    initLocalHint: "\u5728\u672C\u5730\u8DEF\u5F84\u514B\u9686\u5DF2\u7ED1\u5B9A\u7684\u5E73\u53F0\u4ED3\u5E93\uFF08\u6216\u65B0\u5EFA git \u4ED3\u5E93\uFF09\u3002",
    workspaceNotConfigured: "请先设置 CI/CD 工作区目录。",
    runnerSelect: "Runner",
    runnerSelectPlaceholder: "\u9009\u62E9 Runner",
    runnerDirty: "\u5305\u542B\u672A\u63D0\u4EA4\u7684\u5DE5\u4F5C\u533A\u6539\u52A8",
    runnerNoDefault: "\u8BF7\u4E3A\u8BE5\u9879\u76EE\u9009\u62E9 Runner",
    cloudReplicas: "\u526F\u672C\u6570",
    cloudNote: "\u9996\u6B21\u4F7F\u7528 DevOps \u5E73\u53F0\u4F1A\u81EA\u52A8\u521B\u5EFA/\u5173\u8054\u540C\u540D\u5E73\u53F0\u4ED3\u5E93\uFF0C\u5E76\u5148\u628A\u672C\u5730\u5F53\u524D HEAD \u63A8\u9001\u4E0A\u53BB\uFF0C\u518D\u4E91\u7AEF\u6784\u5EFA\u5E76\u90E8\u7F72\u3002",
    cloudBindNote: "\u5DF2\u7ED1\u5B9A\u5E73\u53F0\u4ED3\u5E93",
    settingsLocal: "设置工作区目录",
    settingsLocalHint: "\u9879\u76EE\u4F4D\u4E8E <\u5DE5\u4F5C\u533A>/repos/<\u9879\u76EE\u540D>\uFF1B\u672C\u5730\u90E8\u7F72\u7ED1\u5B9A 127.0.0.1\uFF0C\u5E76\u5728\u7AEF\u53E3\u8303\u56F4\u5185\u5206\u914D\u7AEF\u53E3\u3002",
    workspaceRoot: "\u5DE5\u4F5C\u533A\u76EE\u5F55\uFF08\u7EDD\u5BF9\u8DEF\u5F84\uFF09",
    portMin: "\u7AEF\u53E3\u8303\u56F4\u8D77\u70B9",
    portMax: "\u7AEF\u53E3\u8303\u56F4\u7EC8\u70B9",
    saveLocal: "\u4FDD\u5B58\u672C\u5730\u8BBE\u7F6E",
    envLocal: "\u672C\u5730\u73AF\u5883",
    envRunner: "SSH Runner",
    dockerOk: (version) => `Docker ${version} \u8FD0\u884C\u4E2D`,
    dockerStopped: "Docker \u5DF2\u5B89\u88C5\u4F46\u5F15\u64CE\u672A\u8FD0\u884C\uFF0C\u8BF7\u5148\u542F\u52A8 Docker Desktop\u3002",
    dockerMissing: "\u672A\u68C0\u6D4B\u5230 Docker\uFF0C\u672C\u5730\u6784\u5EFA\u90E8\u7F72\u9700\u8981 Docker Desktop\u3002",
    dockerInstall: "\u4E0B\u8F7D Docker Desktop",
    runnerSummary: (total, verified) => `\u5DF2\u914D\u7F6E ${total} \u4E2A\uFF0C${verified} \u4E2A\u5DF2\u786E\u8BA4\u6307\u7EB9`,
    runnerNone: "\u5C1A\u672A\u914D\u7F6E SSH Runner",
    manage: "\u7BA1\u7406",
    configure: "\u914D\u7F6E",
    projectListTitle: "CI/CD 工作区",
    moreRuns: "加载更多",
    platformAccess: "平台接入",
    addSshServer: "添加 SSH 服务器",
    projectCount: (n) => `\u5171 ${n} \u4E2A\u9879\u76EE`,
    runnerPanelHint: "\u79C1\u94A5\u4E0E\u5BC6\u7801\u4EC5\u4FDD\u5B58\u5728\u63D2\u4EF6\u5B58\u50A8\u4E2D\uFF0C\u4E0D\u4F1A\u56DE\u663E\u3002\u9996\u6B21\u8FDE\u63A5\u4F1A\u663E\u793A SHA256 \u4E3B\u673A\u6307\u7EB9\uFF0C\u786E\u8BA4\u540E\u624D\u80FD\u4F7F\u7528\u3002",
    runnerNew: "\u65B0\u5EFA Runner",
    runnerName: "\u540D\u79F0",
    runnerHost: "\u4E3B\u673A",
    runnerPort: "SSH \u7AEF\u53E3",
    runnerUser: "SSH \u7528\u6237",
    runnerAuth: "\u8BA4\u8BC1\u65B9\u5F0F",
    runnerAuthKey: "\u79C1\u94A5",
    runnerAuthPassword: "\u5BC6\u7801",
    runnerPrivateKey: "\u79C1\u94A5\uFF08PEM / OpenSSH\uFF09",
    runnerPassword: "SSH \u5BC6\u7801",
    runnerWorkdir: "\u8FDC\u7AEF\u5DE5\u4F5C\u6839\u76EE\u5F55",
    runnerTest: "\u6D4B\u8BD5\u8FDE\u63A5",
    runnerSave: "\u4FDD\u5B58 Runner",
    runnerSaved: "Runner \u5DF2\u4FDD\u5B58",
    runnerDelete: "\u5220\u9664",
    runnerDeleteWarn: "\u5220\u9664\u8BE5 Runner \u914D\u7F6E\uFF1F\u4E0D\u4F1A\u81EA\u52A8\u505C\u6B62\u6B63\u5728\u8FD0\u884C\u7684\u5BB9\u5668\u3002",
    runnerFingerprint: "\u4E3B\u673A\u5BC6\u94A5\u6307\u7EB9",
    runnerUnverified: "\u8BF7\u6838\u5BF9\u8BE5 SHA256 \u6307\u7EB9\u5E76\u786E\u8BA4\uFF0C\u4E4B\u540E\u624D\u80FD\u4F7F\u7528\u8BE5 Runner\u3002",
    runnerConfirmFingerprint: "\u4FE1\u4EFB\u6307\u7EB9\u5E76\u4FDD\u5B58",
    runnerKeepSecret: "\u7559\u7A7A\u4FDD\u6301\u5DF2\u4FDD\u5B58\u7684\u51ED\u636E",
    runnerTestOk: "SSH \u5DF2\u8FDE\u63A5",
    runnerFingerprintMissing: "\u5C1A\u672A\u786E\u8BA4\u4E3B\u673A\u5BC6\u94A5\u6307\u7EB9",
    runnerJumpFingerprintMissing: "\u8DF3\u677F\u673A\u4E3B\u673A\u6307\u7EB9\u5C1A\u672A\u786E\u8BA4",
    runnerJmsHint: "JumpServer \u7279\u6B8A\u7528\u6237\u540D\u76F4\u8FDE\uFF1A\u4E3B\u673A\u586B\u5821\u5792\u673A\u5730\u5740\uFF0C\u7AEF\u53E3\u586B Koko \u7AEF\u53E3\uFF08\u901A\u5E38 2222\uFF09\uFF0C\u7528\u6237\u540D\u586B\u300C\u5821\u5792\u673A\u8D26\u53F7@\u8D44\u4EA7\u8D26\u53F7@\u8D44\u4EA7IP@\u5821\u5792\u673A\u5730\u5740\u300D\uFF0C\u5BC6\u7801/\u79C1\u94A5\u586B\u5821\u5792\u673A\u8D26\u53F7\u7684\u3002",
    jumpSection: "\u8DF3\u677F\u673A\uFF08\u53EF\u9009\uFF09",
    jumpEnable: "\u7ECF\u8DF3\u677F\u673A\u8FDE\u63A5\uFF08ProxyJump\uFF09",
    jumpHost: "\u8DF3\u677F\u673A\u5730\u5740",
    jumpPort: "\u8DF3\u677F\u673A SSH \u7AEF\u53E3",
    jumpUser: "\u8DF3\u677F\u673A SSH \u7528\u6237",
    jumpAuth: "\u8DF3\u677F\u673A\u8BA4\u8BC1\u65B9\u5F0F",
    jumpPrivateKey: "\u8DF3\u677F\u673A\u79C1\u94A5\uFF08PEM / OpenSSH\uFF09",
    jumpPassword: "\u8DF3\u677F\u673A SSH \u5BC6\u7801",
    jumpFingerprint: "\u8DF3\u677F\u673A\u4E3B\u673A\u5BC6\u94A5\u6307\u7EB9",
    jumpVia: "\u7ECF\u8DF3\u677F\u673A",
    jumpHint: "\u4EC5\u9002\u7528\u4E8E\u5141\u8BB8 TCP \u8F6C\u53D1\u7684\u666E\u901A SSH \u8DF3\u677F\u673A\uFF08ProxyJump\uFF09\u3002JumpServer \u672C\u8EAB\u4E0D\u652F\u6301 ProxyJump\uFF0C\u8BF7\u6539\u7528\u4E0A\u9762\u7684\u7279\u6B8A\u7528\u6237\u540D\u76F4\u8FDE\u683C\u5F0F\u3002",
    runTitle: "\u8FD0\u884C\u8BE6\u60C5",
    runProject: "\u9879\u76EE",
    runPlatform: "\u5E73\u53F0",
    runState: "\u72B6\u6001",
    runStages: "\u9636\u6BB5",
    runImage: "\u955C\u50CF",
    runCommit: "\u63D0\u4EA4",
    runRunner: "Runner",
    runEndpoint: "\u8BBF\u95EE\u5730\u5740",
    runError: "\u9519\u8BEF",
    runLogs: "\u65E5\u5FD7",
    refreshLogs: "\u5237\u65B0\u65E5\u5FD7",
    loadMore: "\u52A0\u8F7D\u66F4\u591A",
    noLogs: "\u6682\u65E0\u65E5\u5FD7\u3002",
    stopConfirm: "\u505C\u6B62\u8FD9\u6B21\u8FD0\u884C\u6216\u90E8\u7F72\uFF1F",
    runModalHint: "\u6784\u5EFA\u4E0E\u90E8\u7F72\u662F\u4E00\u4E2A\u6574\u4F53\uFF1B\u505C\u6B62\u4F1A\u53D6\u6D88\u8FDB\u884C\u4E2D\u7684\u4EFB\u52A1\uFF0C\u6216\u505C\u6B62\u5DF2\u8FD0\u884C\u7684\u90E8\u7F72\u5BB9\u5668\u3002",
    logsLoading: "\u65E5\u5FD7\u52A0\u8F7D\u4E2D\u2026",
    readyLabel: "\u5C31\u7EEA",
    notReadyLabel: "\u672A\u5C31\u7EEA",
    stateLabel: "\u72B6\u6001",
    replicasLabel: "\u526F\u672C",
    buildAndDeployStarted: (runId) => `\u5DF2\u53D1\u8D77\u6784\u5EFA\u5E76\u90E8\u7F72\uFF1A${runId}`,
    stopped: "\u5DF2\u8BF7\u6C42\u505C\u6B62",
    deployed: "\u5DF2\u5B8C\u6210",
    unnamedProject: "\u9879\u76EE"
  }
};
var PLATFORM_ORDER = ["local", "runner", "cloud"];
var STAGE_LABELS = { build: "stageBuild", test: "stageTest", deploy: "stageDeploy" };
function apply(ctx, config) {
  const services = ctx.profile.services;
  const pendingKey = JSON.stringify(["cicd", config.binding, config.revision]);
  function readPending(key) {
    try {
      return JSON.parse(window.sessionStorage.getItem(key) ?? "null");
    } catch {
      return null;
    }
  }
  function writePending(key, value) {
    window.sessionStorage.setItem(key, JSON.stringify(value));
  }
  function clearPending(key, operationId) {
    if (readPending(key)?.operationId === operationId) window.sessionStorage.removeItem(key);
  }
  const readToken = (name) => {
    try {
      return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    } catch {
      return "";
    }
  };
  const prefersDark = (() => {
    try {
      return window.matchMedia("(prefers-color-scheme: dark)").matches;
    } catch {
      return false;
    }
  })();
  const palette = {
    surface: readToken("--agnes-bg-surface-elevated") || (prefersDark ? "#242724" : "#ffffff"),
    subtle: readToken("--agnes-bg-subtle") || (prefersDark ? "#1b1d1b" : "#f4f5f6"),
    text: readToken("--agnes-text-primary") || (prefersDark ? "#f2f3ee" : "#191c1f"),
    muted: readToken("--agnes-text-secondary") || (prefersDark ? "#a5aba5" : "#6b7280"),
    line: readToken("--agnes-line-subtle") || (prefersDark ? "rgba(255,255,255,0.14)" : "rgba(0,0,0,0.10)"),
    danger: readToken("--agnes-status-danger-solid") || "#d93036",
    dangerBg: readToken("--agnes-status-danger-bg") || (prefersDark ? "#3a2123" : "#fdeeee"),
    success: readToken("--agnes-status-success-solid") || "#128a4b",
    successBg: readToken("--agnes-status-success-bg") || (prefersDark ? "#1f3326" : "#ecfdf3"),
    warning: readToken("--agnes-status-warning-solid") || "#b26a00",
    warningBg: readToken("--agnes-status-warning-bg") || (prefersDark ? "#3a2f1a" : "#fff8e6"),
    radiusLg: "12px",
    radiusMd: "8px",
    mono: '"SFMono-Regular", ui-monospace, Menlo, Consolas, monospace'
  };
  const style = {
    between: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px", flexWrap: "wrap" },
    grid3: {
      display: "grid",
      gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
      gap: "12px"
    },
    card: {
      border: `1px solid ${palette.line}`,
      borderRadius: palette.radiusLg,
      padding: "16px",
      marginBottom: "14px",
      background: palette.surface,
      color: palette.text
    },
    platformCard: {
      border: `1px solid ${palette.line}`,
      borderRadius: palette.radiusMd,
      padding: "12px",
      background: palette.subtle,
      display: "flex",
      flexDirection: "column",
      gap: "8px",
      minWidth: 0
    },
    platformHead: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" },
    platformTitle: { fontSize: "13px", fontWeight: 650 },
    pill: {
      display: "inline-flex",
      alignItems: "center",
      gap: "5px",
      borderRadius: "999px",
      padding: "1px 8px",
      fontSize: "11px",
      fontWeight: 600,
      lineHeight: "18px",
      border: `1px solid ${palette.line}`,
      whiteSpace: "nowrap"
    },
    code: {
      fontFamily: palette.mono,
      fontSize: "11px",
      padding: "2px 5px",
      borderRadius: "4px",
      background: palette.subtle,
      overflowWrap: "anywhere"
    },
    pre: {
      fontFamily: palette.mono,
      fontSize: "12px",
      whiteSpace: "pre-wrap",
      wordBreak: "break-word",
      background: palette.subtle,
      color: palette.text,
      padding: "10px",
      borderRadius: palette.radiusMd,
      margin: "8px 0",
      maxHeight: "260px",
      overflow: "auto"
    },
    input: { display: "block", width: "100%", marginTop: "4px", boxSizing: "border-box" },
    field: { display: "block", marginBottom: "10px", fontSize: "13px" },
    dangerBox: {
      border: `1px solid ${palette.danger}`,
      background: palette.dangerBg,
      color: palette.text,
      borderRadius: palette.radiusMd,
      padding: "12px",
      marginTop: "8px",
      fontSize: "13px",
      lineHeight: 1.6
    },
    keyBox: {
      fontFamily: palette.mono,
      fontSize: "12px",
      wordBreak: "break-all",
      background: palette.subtle,
      color: palette.text,
      padding: "8px",
      borderRadius: palette.radiusMd,
      marginTop: "6px"
    },
    docSection: { marginTop: "14px", paddingTop: "12px", borderTop: `1px solid ${palette.line}` },
    docHeading: { margin: "0 0 6px", fontSize: "14px", fontWeight: 650 },
    docText: { margin: "6px 0", fontSize: "13px", lineHeight: 1.6 }
  };
  const NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,61}[a-z0-9]$/;
  const RESERVED_NAMES = /* @__PURE__ */ new Set(["admin", "api", "internal", "system", "root", "cicd"]);
  function nameIssue(name, t) {
    if (!name) return "";
    if (!NAME_PATTERN.test(name)) return t.nameRule;
    if (RESERVED_NAMES.has(name)) return t.nameReserved;
    return "";
  }
  const stateColor = (state) => {
    if (state === "succeeded") return palette.success;
    if (state === "failed") return palette.danger;
    if (state === "running" || state === "queued") return palette.warning;
    return palette.muted;
  };
  const platformLabel = (t, platform) => platform === "local" ? t.localPlatform : platform === "runner" ? t.runnerPlatform : t.cloudPlatform;
  const stateLabel = (t, state) => {
    switch (state) {
      case "queued":
        return t.stateQueued;
      case "running":
        return t.stateRunning;
      case "succeeded":
        return t.stateSucceeded;
      case "failed":
        return t.stateFailed;
      case "cancelled":
        return t.stateCancelled;
      default:
        return state;
    }
  };
  const deployLabel = (t, state) => state === "running" ? t.deployRunning : state === "stopped" ? t.deployStopped : state === "failed" ? t.deployFailed : state;
  const triggerLabel = (t, trigger) => trigger === "page" ? t.triggerPage : trigger === "agent" ? t.triggerAgent : t.triggerUnknown;
  const formatWhen = (iso) => {
    if (!iso) return "";
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return String(iso);
    const pad = (value) => String(value).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  };
  const shortSha = (sha) => sha ? String(sha).slice(0, 8) : "";
  function CicdPage({ view, connectionEditor, runners = [], onAddRunner, onOpenPlatform, refreshVersion } = {}) {
    const editingConnection = !!connectionEditor;
    const connectionId = connectionEditor?.id;
    const operationKey = editingConnection ? pendingKey + ":ssh" : pendingKey;
    const locale = React.useSyncExternalStore(ctx.locale.subscribe, () => ctx.locale.locale);
    const t = strings[locale] ?? strings.en;
    const [configStatus, setConfigStatus] = React.useState(null);
    const [projects, setProjects] = React.useState([]);
    const [busy, setBusy] = React.useState(true);
    const [error, setError] = React.useState("");
    const [notice, setNotice] = React.useState("");
    const [operation, setOperation] = React.useState(() => readPending(operationKey));
    const [panel, setPanel] = React.useState(null);
    const [panelError, setPanelError] = React.useState("");
    const [panelNotice, setPanelNotice] = React.useState("");
    const [returnToCreate, setReturnToCreate] = React.useState(false);
    const [createForm, setCreateForm] = React.useState({ name: "", description: "" });
    const [localForm, setLocalForm] = React.useState({
      workspaceRoot: "",
      portMin: "18080",
      portMax: "18180"
    });
    const [runnerForm, setRunnerForm] = React.useState({ ...EMPTY_RUNNER_FORM });
    const [runnerEditingId, setRunnerEditingId] = React.useState("");
    const [runnerResult, setRunnerResult] = React.useState(null);
    const [runnerError, setRunnerError] = React.useState("");
    const [runnerNotice, setRunnerNotice] = React.useState("");
    const [runModal, setRunModal] = React.useState(null);
    const [deleteDialog, setDeleteDialog] = React.useState(null);
    const [runnerDirty, setRunnerDirty] = React.useState({});
    const [cloudReplicas, setCloudReplicas] = React.useState({});
    const [expandedProjects, setExpandedProjects] = React.useState({});
    const [runFilters, setRunFilters] = React.useState({ projectId: "", platform: "", state: "" });
    const live = React.useRef(false);
    const locked = React.useRef(false);
    const loadedConnection = React.useRef(false);
    const checkingOperation = React.useRef(false);
    const [runRefresh, setRunRefresh] = React.useState(0);
    const [historyPage, setHistoryPage] = React.useState(1);
    const loadConfig = React.useCallback(async () => {
      const status = await services.query("cicd.config.status", {});
      if (!live.current) return;
      setConfigStatus(status);
    }, []);
    const loadData = React.useCallback(async () => {
      if (editingConnection) {
        if (!connectionId || loadedConnection.current) return;
        const result = await services.query("cicd.runner.list", {});
        if (!live.current) return;
        loadedConnection.current = true;
        const existing = result?.runners?.find((runner) => runner.id === connectionId);
        if (existing) {
          setRunnerEditingId(existing.id);
          setRunnerForm(runnerFormFromView(existing));
        } else setRunnerError(t.runnerNone);
        return;
      }
      const result = await services.query("cicd.project.list", {});
      if (live.current) setProjects(result?.projects ?? []);
    }, [editingConnection, connectionId, t.runnerNone]);
    const refreshAll = React.useCallback(async () => {
      if (view === "projects") await Promise.all([loadConfig(), loadData()]);
      else await loadData();
    }, [loadConfig, loadData, view]);
    const run = React.useCallback(async (work) => {
      if (locked.current) return;
      locked.current = true;
      setBusy(true);
      setError("");
      try {
        await work();
      } catch (failure) {
        if (live.current) setError(failure instanceof Error ? failure.message : t.failed);
      } finally {
        locked.current = false;
        if (live.current) setBusy(false);
      }
    }, [t.failed]);
    const effectOutput = (result) => result?.output ?? result;
    const receipt = React.useCallback(
      async (result, operationId) => {
        const final = ["completed", "refused", "cancelled"].includes(result.state);
        if (final) {
          clearPending(operationKey, operationId);
          if (live.current) setOperation(null);
        }
        if (!live.current) return;
        if (result.state === "approval-required") {
          setNotice(t.approve);
          return;
        }
        const payload = effectOutput(result);
        if (result.state === "completed") {
          setNotice("");
          if (payload?.ok === false) {
            const reason = payload.error?.message ?? payload.error?.code ?? "";
            setError(`${t.failed}\uFF1A${reason || t.unknownHint}`);
            return;
          }
          await refreshAll();
          return;
        }
        const detail = result?.error?.message ?? result?.message ?? result?.reason ?? (result.state === "unknown" ? t.unknownHint : result.state);
        setError(detail ? `${t.failed}\uFF1A${String(detail)}` : t.failed);
      },
      [refreshAll, operationKey, t.approve, t.failed, t.unknownHint]
    );
    const check = React.useCallback(
      async () => {
        if (!live.current || checkingOperation.current) return;
        const saved = readPending(operationKey);
        if (!saved) {
          setOperation(null);
          return;
        }
        checkingOperation.current = true;
        try {
          let result = await services.readOperation(saved.service, saved.operationId);
          if (!live.current || readPending(operationKey)?.operationId !== saved.operationId) return;
          if (result.state === "approval-required") {
            result = await services.effect(saved.service, saved.input, { operationId: saved.operationId });
          }
          await receipt(result, saved.operationId);
        } finally {
          checkingOperation.current = false;
        }
      },
      [receipt, operationKey]
    );
    React.useEffect(() => {
      live.current = true;
      void run(async () => {
        await refreshAll();
      });
      return () => {
        live.current = false;
      };
    }, [refreshAll, run, refreshVersion]);
    React.useEffect(() => {
      if (!operation) return;
      let attempts = 0;
      const verify = () => {
        void check().catch((failure) => {
          if (live.current) setError(failure instanceof Error ? failure.message : t.failed);
        });
      };
      const timer = setInterval(() => {
        if (++attempts > 20 || !readPending(operationKey)) {
          clearInterval(timer);
          if (attempts > 20 && live.current) setNotice(t.unknownHint);
          return;
        }
        if (!locked.current) verify();
      }, 2500);
      if (!locked.current) verify();
      return () => clearInterval(timer);
    }, [operation, check, operationKey, t.failed, t.unknownHint]);
    function dispatch(service, input, onDone) {
      if (locked.current || readPending(operationKey)) return;
      const operationId = crypto.randomUUID();
      const pending = { service, operationId, input };
      writePending(operationKey, pending);
      setOperation(pending);
      return run(async () => {
        const result = await services.effect(service, input, { operationId });
        if (live.current && onDone) onDone(result);
        await receipt(result, operationId);
      });
    }
    React.useEffect(() => {
      const runId = runModal?.runId;
      if (!runId) return;
      let current = true;
      let timer;
      let cursor = 0;
      const tick = async () => {
        try {
          const { run: result } = await services.query("cicd.run.status", { runId });
          if (!current) return;
          let nextPage;
          do {
            const page = await services.query("cicd.run.logs", { runId, cursor: String(cursor), limit: 1000 });
            if (!current) return;
            const lines = page?.lines ?? [];
            nextPage = lines.length > 0 && Number(page?.nextCursor) > cursor;
            cursor += lines.length;
            setRunModal((previous) => previous?.runId === runId ? {
              ...previous, run: result, lines: [...previous.lines, ...lines], logsLoading: false, statusError: ""
            } : previous);
          } while (nextPage && cursor < 4000);
          if (["queued", "running"].includes(result?.state) || ["pending", "starting", "running"].includes(result?.deployState)) {
            timer = setTimeout(tick, 2000);
          }
        } catch (failure) {
          if (current) setRunModal((previous) => previous?.runId === runId ? {
            ...previous, statusError: failure instanceof Error ? failure.message : t.failed, logsLoading: false
          } : previous);
        }
      };
      void tick();
      return () => {
        current = false;
        clearTimeout(timer);
      };
    }, [runModal?.runId, runRefresh, t.failed]);
    function openRunModal(runId, projectName) {
      setRunRefresh((value) => value + 1);
      setRunModal({ runId, projectName: projectName ?? "", run: null, lines: [], logsLoading: true, statusError: "" });
    }
    function refreshNow() {
      if (operation) {
        void run(check);
        return;
      }
      void run(async () => {
        await refreshAll();
      });
    }
    function toggleProject(projectId) {
      setExpandedProjects((current) => ({ ...current, [projectId]: !current[projectId] }));
    }
    function setRunFilter(key, value) {
      setHistoryPage(1);
      setRunFilters((current) => ({ ...current, [key]: value }));
    }
    function openLocalSettings(fromCreate = false) {
      const status = configStatus ?? {};
      setReturnToCreate(fromCreate);
      setLocalForm({
        workspaceRoot: status.local?.workspaceRoot || "",
        portMin: String(status.local?.portMin ?? 18080),
        portMax: String(status.local?.portMax ?? 18180)
      });
      setPanelError("");
      setPanelNotice("");
      setPanel("settings-local");
    }
    function saveLocal(event) {
      event.preventDefault();
      setPanelError("");
      setPanelNotice("");
      const input = {
        workspaceRoot: localForm.workspaceRoot.trim(),
        portMin: Math.trunc(Number(localForm.portMin)),
        portMax: Math.trunc(Number(localForm.portMax))
      };
      dispatch("cicd.local.save", input, (receiptResult) => {
        const out = effectOutput(receiptResult);
        if (receiptResult?.state !== "completed") return;
        if (out?.ok === false) {
          setPanelError(out.error?.message ?? t.failed);
          return;
        }
        if (out?.localReady) setConfigStatus(out);
        if (returnToCreate) {
          setPanel("create");
          setNotice(t.saved);
        } else setPanelNotice(t.saved);
      });
    }
    function openCreate() {
      setCreateForm({ name: "", description: "" });
      setPanelError("");
      setPanelNotice("");
      setPanel("create");
    }
    function submitCreate(event) {
      event.preventDefault();
      setPanelError("");
      const name = createForm.name.trim();
      const issue = nameIssue(name, t);
      if (!configStatus?.localReady) {
        setPanelError(t.workspaceNotConfigured);
        return;
      }
      if (issue) {
        setPanelError(`${t.failed}\uFF1A${issue}`);
        return;
      }
      dispatch(
        "cicd.project.create",
        {
          name,
          ...createForm.description.trim() ? { description: createForm.description.trim() } : {}
        },
        (receiptResult) => {
          const out = effectOutput(receiptResult);
          if (receiptResult?.state !== "completed") return;
          if (out?.ok === false) {
            setPanelError(out.error?.message ?? t.failed);
            return;
          }
          setPanel(null);
          setNotice(t.projectCreated);
          void refreshAll();
        }
      );
    }
    function updateDefaultRunner(project, runnerId) {
      dispatch("cicd.project.update", { projectId: project.projectId, defaultRunnerId: runnerId || "" });
    }
    function initLocal(project) {
      dispatch("cicd.project.init.local", { projectId: project.projectId }, (receiptResult) => {
        const out = effectOutput(receiptResult);
        if (receiptResult?.state !== "completed") return;
        if (out?.ok === false) setError(`${t.failed}\uFF1A${out.error?.message ?? ""}`);
        else {
          setNotice(t.saved);
          void refreshAll();
        }
      });
    }
    function confirmDelete(keepCloudRepo = false) {
      const target = deleteDialog;
      if (!target) return;
      if (target.confirmName.trim() !== target.project.name) {
        setDeleteDialog({ ...target, error: t.deleteMismatch, canLocalOnly: false });
        return;
      }
      dispatch(
        "cicd.project.delete",
        {
          projectId: target.project.projectId,
          confirmName: target.confirmName.trim(),
          ...keepCloudRepo ? { keepCloudRepo: true } : {}
        },
        (receiptResult) => {
          const out = effectOutput(receiptResult);
          if (receiptResult?.state !== "completed") return;
          if (out?.ok === false) {
            setDeleteDialog({
              ...target,
              error: out.error?.message ?? t.failed,
              canLocalOnly: out.error?.code === "PLATFORM_DELETE_FAILED"
            });
            return;
          }
          setDeleteDialog(null);
          void refreshAll();
        }
      );
    }
    function startProjectRun(project, platform) {
      if (platform === "runner" && !project.defaultRunnerId) {
        setError(t.runnerNoDefault);
        return;
      }
      const input = {
        projectId: project.projectId,
        platform,
        trigger: "page",
        ...platform === "runner" ? {
          ...project.defaultRunnerId ? { runnerId: project.defaultRunnerId } : {},
          ...runnerDirty[project.projectId] ? { includeUncommitted: true } : {}
        } : {},
        ...platform === "cloud" ? { replicas: Math.min(Math.max(Number(cloudReplicas[project.projectId]) || 1, 1), 5) } : {}
      };
      return dispatch("cicd.run.start", input, (receiptResult) => {
        const out = effectOutput(receiptResult);
        if (receiptResult?.state !== "completed") return;
        if (out?.ok === false) {
          setError(`${t.failed}\uFF1A${out.error?.message ?? ""}`);
          return;
        }
        if (out?.runId) openRunModal(out.runId, project.name);
        void refreshAll();
      });
    }
    function stopRun(runId) {
      dispatch("cicd.run.stop", { runId }, (receiptResult) => {
        const out = effectOutput(receiptResult);
        if (receiptResult?.state !== "completed") return;
        if (out?.ok === false) {
          setError(`${t.failed}\uFF1A${out.error?.message ?? ""}`);
          return;
        }
        setNotice(t.stopped);
        void refreshAll();
      });
    }
    function runnerPayload(fingerprint, jumpFingerprint) {
      const jump = runnerForm.useJump ? {
        host: runnerForm.jumpHost.trim(),
        port: Number(runnerForm.jumpPort) || 22,
        username: runnerForm.jumpUsername.trim(),
        authType: runnerForm.jumpAuthType,
        ...runnerForm.jumpPrivateKey.trim() ? { privateKey: runnerForm.jumpPrivateKey } : {},
        ...runnerForm.jumpPassword.trim() ? { password: runnerForm.jumpPassword } : {},
        ...jumpFingerprint ? { fingerprint: jumpFingerprint } : {}
      } : null;
      return {
        ...runnerEditingId ? { id: runnerEditingId } : {},
        name: runnerForm.name.trim(),
        host: runnerForm.host.trim(),
        port: Number(runnerForm.port) || 22,
        username: runnerForm.username.trim(),
        authType: runnerForm.authType,
        workdir: runnerForm.workdir.trim(),
        ...runnerForm.privateKey.trim() ? { privateKey: runnerForm.privateKey } : {},
        ...runnerForm.password.trim() ? { password: runnerForm.password } : {},
        ...fingerprint ? { fingerprint } : {},
        ...jump ? { jump } : { removeJump: true }
      };
    }
    function saveRunnerForm(fingerprintOverride, jumpFingerprintOverride) {
      setRunnerError("");
      setRunnerNotice("");
      const fingerprint = (fingerprintOverride ?? runnerForm.fingerprint).trim();
      const jumpFingerprint = runnerForm.useJump ? (jumpFingerprintOverride ?? runnerForm.jumpFingerprint).trim() : "";
      dispatch(
        "cicd.runner.save",
        runnerPayload(fingerprint || void 0, jumpFingerprint || void 0),
        async (receiptResult) => {
          const out = effectOutput(receiptResult);
          if (receiptResult?.state !== "completed") return;
          if (out?.ok === false) {
            setRunnerError(out.error?.message ?? t.failed);
            return;
          }
          const saved = out.runner;
          if (!saved) return;
          setRunnerEditingId(saved.id);
          setRunnerForm(runnerFormFromView(saved));
          setRunnerResult(null);
          setRunnerNotice(t.runnerSaved);
          if (connectionEditor) {
            connectionEditor.saved();
            return;
          }
          await refreshAll();
        }
      );
    }
    function testRunnerForm() {
      setRunnerError("");
      setRunnerNotice("");
      setRunnerResult(null);
      const fingerprint = runnerForm.fingerprint.trim();
      const jumpFingerprint = runnerForm.useJump ? runnerForm.jumpFingerprint.trim() : "";
      dispatch(
        "cicd.runner.test",
        runnerPayload(fingerprint || void 0, jumpFingerprint || void 0),
        (receiptResult) => {
          const out = effectOutput(receiptResult);
          if (receiptResult?.state !== "completed") return;
          if (out?.ok === false && out.rejected) {
            setRunnerError(out.error?.message ?? t.failed);
            return;
          }
          setRunnerResult(out.test ?? out);
        }
      );
    }
    function modal(title, body, onClose, wide = false) {
      return h(Dialog, {
        title, open: true, size: wide ? "lg" : "md", footer: null,
        mask: { closable: false }, onCancel: onClose
      }, body);
    }
    function pill(text, tone = "neutral") {
      const color = tone === "ok" ? palette.success : tone === "bad" ? palette.danger : tone === "warn" ? palette.warning : palette.muted;
      const bg = tone === "ok" ? palette.successBg : tone === "bad" ? palette.dangerBg : tone === "warn" ? palette.warningBg : palette.subtle;
      return h("span", { style: { ...style.pill, color, background: bg, borderColor: color } }, text);
    }
    function runTone(run2) {
      if (!run2) return "neutral";
      if (run2.state === "failed") return "bad";
      if (run2.state === "cancelled") return "neutral";
      if (run2.state === "succeeded") {
        if (run2.deployState === "failed") return "bad";
        if (run2.deployState === "stopped") return "neutral";
        return "ok";
      }
      return "warn";
    }
    function runSummaryLine(run2, projectName) {
      if (!run2) return h("span", { style: style.muted }, t.noRuns);
      const stateText = stateLabel(t, run2.state);
      const deploy = run2.deployState ? ` \xB7 ${run2.deployState === "running" ? t.deployRunning : run2.deployState === "failed" ? t.deployFailed : run2.deployState === "stopped" ? t.deployStopped : run2.deployState}` : "";
      const stage = run2.currentStage ? ` \xB7 ${t[STAGE_LABELS[run2.currentStage]] ?? run2.currentStage}` : "";
      const endpoint = run2.endpointUrl ? ` \xB7 ${run2.endpointUrl}` : "";
      return h(
        "div",
        { style: { display: "flex", flexDirection: "column", gap: "4px", minWidth: 0 } },
        h(
          "div",
          { style: { ...style.row, gap: "6px" } },
          pill(`${t.latestRun} \xB7 ${stateText}${deploy}${stage}`, runTone(run2)),
          h(
            "button",
            { type: "button", onClick: () => openRunModal(run2.runId, projectName) },
            t.viewRun
          ),
          ["queued", "running"].includes(run2.state) || run2.deployState === "running" || run2.deployState === "pending" || run2.deployState === "starting" ? h(
            "button",
            { type: "button", disabled: busy || operation !== null, onClick: () => stopRun(run2.runId) },
            run2.state === "succeeded" ? t.stopDeploy : t.stopRun
          ) : null
        ),
        endpoint ? h("span", { style: { ...style.mono, fontSize: "11px" } }, run2.endpointUrl) : null,
        run2.error ? h("span", { style: { color: palette.danger, fontSize: "12px", lineHeight: 1.5, overflowWrap: "anywhere" } }, run2.error) : null
      );
    }
    function projectPlatformCard(project, platform) {
      const view = project.platforms[platform];
      const activeRun = view.latestRun;
      const active = Boolean(activeRun && ["queued", "running"].includes(activeRun.state));
      const blocked = busy || operation !== null;
      const title = platform === "local" ? t.localPlatform : platform === "runner" ? t.runnerPlatform : t.cloudPlatform;
      const readyPill = pill(view.ready ? t.ready : t.unavailable, view.ready ? "ok" : "warn");
      return h(
        "div",
        { key: platform, style: style.platformCard },
        h("div", { style: style.platformHead }, h("span", { style: style.platformTitle }, title), readyPill),
        view.target ? h("div", { style: { ...style.mono, fontSize: "11px" } }, view.target) : null,
        view.reason ? h("div", { style: { ...style.muted, color: view.ready ? palette.muted : palette.warning } }, view.reason) : null,
        platform === "local" ? h(
          "div",
          { style: { ...style.muted, fontSize: "11px" } },
          project.localDir ? `${t.localDir}\uFF1A${project.localDir}` : t.workspaceNotConfigured
        ) : null,
        platform === "local" && !project.localReady ? h(
          "div",
          null,
          h(
            "button",
            {
              type: "button",
              disabled: blocked || !configStatus?.localReady,
              title: configStatus?.localReady ? t.initLocalHint : t.workspaceNotConfigured,
              onClick: () => initLocal(project)
            },
            t.initLocal
          )
        ) : null,
        platform === "runner" ? h(
          "label",
          { style: { fontSize: "12px", color: palette.muted } },
          t.runnerSelect,
          h(
            "select",
            {
              value: project.defaultRunnerId ?? "",
              disabled: blocked || runners.length === 0,
              style: { display: "block", width: "100%", marginTop: "4px" },
              onChange: (event) => updateDefaultRunner(project, event.currentTarget.value)
            },
            h("option", { value: "" }, t.runnerSelectPlaceholder),
            ...runners.map(
              (runner) => h(
                "option",
                { key: runner.id, value: runner.id },
                `${runner.name}${runner.verified ? "" : " (\u672A\u786E\u8BA4\u6307\u7EB9)"}`
              )
            )
          )
        ) : null,
        platform === "runner" && runners.length === 0 ? h(
          "div",
          null,
          h("button", { type: "button", disabled: blocked, onClick: onAddRunner }, t.addSshServer)
        ) : null,
        platform === "runner" ? h(
          "label",
          { style: { ...style.row, gap: "6px", fontSize: "12px", color: palette.muted, cursor: "pointer" } },
          h("input", {
            type: "checkbox",
            style: style.checkbox,
            checked: Boolean(runnerDirty[project.projectId]),
            onChange: (event) => {
              const checked = event.currentTarget.checked;
              setRunnerDirty((current) => ({
                ...current,
                [project.projectId]: checked
              }));
            }
          }),
          t.runnerDirty
        ) : null,
        platform === "cloud" && !configStatus?.cloudReady ? h(Button, {
          onClick: onOpenPlatform, appearance: "ghost"
        }, t.platformAccess) : null,
        platform === "cloud" ? h(
          "div",
          { style: style.row },
          h(
            "label",
            { style: { fontSize: "12px", color: palette.muted } },
            t.cloudReplicas,
            h("input", {
              type: "number",
              min: 1,
              max: 5,
              value: cloudReplicas[project.projectId] ?? "1",
              style: { width: "64px", marginLeft: "6px" },
              onChange: (event) => {
                const value = event.currentTarget.value;
                setCloudReplicas((current) => ({
                  ...current,
                  [project.projectId]: value
                }));
              }
            })
          )
        ) : null,
        platform === "cloud" ? h("div", { style: { ...style.muted, fontSize: "11px" } }, project.cloud ? `${t.cloudBindNote}\uFF1A${project.cloud.gitUrl}` : t.cloudNote) : null,
        h(
          "div",
          { style: { ...style.row, marginTop: "2px" } },
          h(
            "button",
            {
              type: "button",
              disabled: blocked || !view.ready || active,
              title: !view.ready ? view.reason : active ? t.runningBusy : void 0,
              onClick: () => startProjectRun(project, platform)
            },
            t.buildDeploy
          )
        ),
        activeRun ? runSummaryLine(activeRun, project.name) : h("div", { style: style.muted }, t.noRuns)
      );
    }
    function channelSummaryChip(project, platform) {
      const view = project.platforms?.[platform];
      if (!view) return null;
      const latest = view.latestRun;
      const deploying = Boolean(latest && latest.deployState === "running");
      const busy2 = Boolean(latest && ["queued", "running"].includes(latest.state));
      return h(
        "div",
        {
          key: platform,
          title: view.reason ?? view.target ?? "",
          style: {
            display: "inline-flex",
            alignItems: "center",
            gap: "6px",
            flexWrap: "wrap",
            padding: "4px 8px",
            border: `1px solid ${palette.line}`,
            borderRadius: palette.radiusMd,
            background: palette.subtle
          }
        },
        h("span", { style: { fontSize: "12px", fontWeight: 600, color: palette.text } }, platformLabel(t, platform)),
        pill(view.ready ? t.ready : t.unavailable, view.ready ? "ok" : "warn"),
        deploying ? pill(t.deployRunning, "ok") : busy2 ? pill(stateLabel(t, latest.state), "warn") : null,
        deploying && latest.endpointUrl ? h("span", { style: { ...style.muted, fontFamily: palette.mono, fontSize: "11px" } }, latest.endpointUrl) : null
      );
    }
    function runRecordRow(run2) {
      return h(
        "div",
        {
          key: run2.runId,
          style: {
            border: `1px solid ${palette.line}`,
            borderRadius: palette.radiusMd,
            padding: "8px 10px",
            background: palette.surface
          }
        },
        h(
          "div",
          { style: { ...style.between, gap: "8px" } },
          h(
            "div",
            { style: { minWidth: 0, flex: "1 1 280px" } },
            h(
              "div",
              { style: { ...style.row, gap: "6px" } },
              h(
                "span",
                { style: { fontSize: "12px", fontWeight: 600, fontVariantNumeric: "tabular-nums", color: palette.text } },
                formatWhen(run2.createdAt)
              ),
              h("strong", { style: { fontSize: "12px", color: palette.text } }, run2.projectName ?? run2.projectId ?? ""),
              pill(platformLabel(t, run2.platform), "neutral"),
              pill(stateLabel(t, run2.state), runTone(run2)),
              run2.deployState ? pill(
                deployLabel(t, run2.deployState),
                run2.deployState === "failed" ? "bad" : run2.deployState === "running" ? "ok" : "neutral"
              ) : null,
              pill(`${t.triggerLabel}\uFF1A${triggerLabel(t, run2.trigger)}`, "neutral")
            ),
            h(
              "div",
              { style: { ...style.muted, fontSize: "11px", marginTop: "4px", overflowWrap: "anywhere" } },
              [
                run2.commitSha ? `${t.runCommit} ${shortSha(run2.commitSha)}` : "",
                run2.runnerName ? `${t.runRunner} ${run2.runnerName}` : "",
                run2.finishedAt ? `${t.finishedAt} ${formatWhen(run2.finishedAt)}` : "",
                run2.endpointUrl ?? "",
                run2.runId
              ].filter(Boolean).join(" \xB7 ")
            ),
            run2.error ? h(
              "div",
              { style: { color: palette.danger, fontSize: "11px", marginTop: "4px", overflowWrap: "anywhere" } },
              run2.error.length > 300 ? `${run2.error.slice(0, 300)}\u2026` : run2.error
            ) : null
          ),
          h(
            "button",
            { type: "button", onClick: () => openRunModal(run2.runId, run2.projectName ?? "") },
            t.viewLogs
          )
        )
      );
    }
    function runHistoryList(rows) {
      return h(
        "div",
        { style: { display: "grid", gap: "8px" } },
        ...rows.map((run2) => runRecordRow(run2))
      );
    }
    function projectCard(project) {
      const expanded = Boolean(expandedProjects[project.projectId]);
      const runs = Array.isArray(project.runs) ? project.runs : [];
      const latest = runs[0];
      return h(
        "article",
        { key: project.projectId, style: style.projectCard, "aria-label": project.name },
        h(
          "div",
          { style: { ...style.between, alignItems: "flex-start" } },
          h(
            "div",
            { style: { minWidth: 0, flex: "1 1 320px" } },
            h(
              "div",
              { style: { ...style.row, gap: "8px" } },
              h("h3", { style: { margin: 0, fontSize: "16px", fontWeight: 650 } }, project.name),
              h("span", { style: { ...style.muted, fontFamily: palette.mono } }, project.projectId),
              pill(t.runCount(runs.length), "neutral"),
              latest ? h(
                "span",
                { style: { ...style.muted, fontSize: "12px" } },
                `${t.latestRun}\uFF1A${formatWhen(latest.createdAt)} \xB7 ${platformLabel(t, latest.platform)} \xB7 ${stateLabel(t, latest.state)}${latest.deployState ? ` \xB7 ${deployLabel(t, latest.deployState)}` : ""}`
              ) : null
            ),
            h("div", { style: { ...style.muted, marginTop: "3px" } }, project.description || t.noDescription),
            h(
              "div",
              { style: { ...style.row, gap: "8px", marginTop: "8px" } },
              ...PLATFORM_ORDER.map((platform) => channelSummaryChip(project, platform))
            )
          ),
          h(
            "div",
            { style: style.row },
            h(
              "button",
              {
                type: "button",
                "aria-expanded": expanded,
                onClick: () => toggleProject(project.projectId)
              },
              expanded ? t.collapse : t.expand
            )
          )
        ),
        expanded ? h(
          "div",
          { style: { marginTop: "12px", paddingTop: "12px", borderTop: `1px solid ${palette.line}` } },
          h(
            "div",
            { style: style.grid3 },
            ...PLATFORM_ORDER.map((platform) => projectPlatformCard(project, platform))
          ),
          h(
            "div",
            { style: { ...style.row, marginTop: "14px" } },
            h(
              "button",
              {
                type: "button",
                disabled: busy || operation !== null,
                onClick: () => setDeleteDialog({ project, confirmName: "", error: "" })
              },
              t.deleteProject
            )
          )
        ) : null
      );
    }
    function createProjectForm() {
      const issue = nameIssue(createForm.name.trim(), t);
      return h(
        "form",
        { onSubmit: submitCreate, className: "cicd-workflow-form" },
        configStatus?.localReady ? h("p", { className: "cicd-workflow-muted" }, configStatus.local.workspaceRoot) : h(
          "div", { className: "cicd-workflow-content" },
          h("p", null, t.workspaceNotConfigured),
          h("div", { className: "cicd-workflow-actions" }, h(Button, { onClick: () => openLocalSettings(true) }, t.configureLocal))
        ),
        panelError ? h("p", { role: "alert", style: { color: palette.danger } }, panelError) : null,
        h(
          "label",
          { style: style.field },
          t.projectName,
          h(SettingsInput, {
            value: createForm.name,
            disabled: busy,
            placeholder: "my-project",
            onChange: (event) => setCreateForm({ ...createForm, name: event.currentTarget.value }),
            surface: "surface"
          })
        ),
        issue ? h("p", { style: { color: palette.danger, fontSize: "12px" } }, issue) : null,
        h(
          "label",
          { style: style.field },
          t.projectDescription,
          h(SettingsTextArea, {
            value: createForm.description,
            rows: 3,
            maxLength: 500,
            disabled: busy,
            onChange: (event) => setCreateForm({ ...createForm, description: event.currentTarget.value }),
            presentation: "field"
          })
        ),
        h(
          "div",
          { style: style.row },
          h(Button, { htmlType: "submit", appearance: "primary", disabled: busy || !!operation || !configStatus?.localReady || Boolean(issue) || !createForm.name.trim() }, t.createProject),
          h("button", { type: "button", onClick: () => setPanel(null) }, t.cancel)
        )
      );
    }
    function localSettingsPanel() {
      return h(
        "div",
        null,
        panelError ? h("p", { role: "alert", style: { color: palette.danger } }, panelError) : null,
        panelNotice ? h("p", { role: "status", style: { color: palette.success } }, panelNotice) : null,
        h("p", { style: { ...style.docText, color: palette.muted } }, t.settingsLocalHint),
        h(
          "form",
          { onSubmit: saveLocal },
          h(
            "label",
            { style: style.field },
            t.workspaceRoot,
            h(SettingsInput, {
              value: localForm.workspaceRoot,
              disabled: busy,
              placeholder: "D:/agh-local",
              onChange: (event) => setLocalForm({ ...localForm, workspaceRoot: event.currentTarget.value }),
              surface: "surface"
            })
          ),
          h(
            "div",
            { style: { display: "flex", gap: "10px" } },
            h(
              "label",
              { style: { ...style.field, flex: "1 1 0" } },
              t.portMin,
              h(SettingsInput, {
                type: "number",
                value: localForm.portMin,
                disabled: busy,
                onChange: (event) => setLocalForm({ ...localForm, portMin: event.currentTarget.value }),
                surface: "surface"
              })
            ),
            h(
              "label",
              { style: { ...style.field, flex: "1 1 0" } },
              t.portMax,
              h(SettingsInput, {
                type: "number",
                value: localForm.portMax,
                disabled: busy,
                onChange: (event) => setLocalForm({ ...localForm, portMax: event.currentTarget.value }),
                surface: "surface"
              })
            )
          ),
          h("button", { type: "submit", disabled: busy }, t.saveLocal)
        )
      );
    }
    function runnerPanel() {
      const field = (label, node) => h("label", { style: style.field }, label, node);
      const editHost = (fieldName, value) => setRunnerForm({
        ...runnerForm,
        [fieldName]: value,
        ...fieldName === "host" || fieldName === "port" ? { fingerprint: "" } : {}
      });
      const editJumpHost = (fieldName, value) => setRunnerForm({
        ...runnerForm,
        [fieldName]: value,
        ...fieldName === "jumpHost" || fieldName === "jumpPort" ? { jumpFingerprint: "" } : {}
      });
      return h(
        "div",
        null,
        runnerError ? h("p", { role: "alert", style: { color: palette.danger } }, runnerError) : null,
        runnerNotice ? h("p", { role: "status", style: { color: palette.success } }, runnerNotice) : null,
        h("p", { style: { ...style.muted, marginTop: "12px" } }, t.runnerPanelHint),
        h(
          "form",
          {
            onSubmit: (event) => {
              event.preventDefault();
              saveRunnerForm();
            }
          },
          field(
            t.runnerName,
            h("input", {
              value: runnerForm.name,
              disabled: busy,
              onChange: (event) => setRunnerForm({ ...runnerForm, name: event.currentTarget.value }),
              style: style.input
            })
          ),
          field(
            t.runnerHost,
            h("input", {
              value: runnerForm.host,
              disabled: busy,
              placeholder: "10.0.0.8 or runner.example.com",
              onChange: (event) => editHost("host", event.currentTarget.value),
              style: style.input
            })
          ),
          h(
            "div",
            { style: { display: "flex", gap: "8px", marginBottom: "10px" } },
            h(
              "label",
              { style: { flex: "0 0 110px", fontSize: "13px" } },
              t.runnerPort,
              h("input", {
                type: "number",
                min: 1,
                max: 65535,
                value: runnerForm.port,
                disabled: busy,
                onChange: (event) => editHost("port", event.currentTarget.value),
                style: style.input
              })
            ),
            h(
              "label",
              { style: { flex: "1 1 auto", fontSize: "13px" } },
              t.runnerUser,
              h("input", {
                value: runnerForm.username,
                disabled: busy,
                onChange: (event) => setRunnerForm({ ...runnerForm, username: event.currentTarget.value }),
                style: style.input
              })
            )
          ),
          h("p", { style: { ...style.muted, marginTop: "-4px" } }, t.runnerJmsHint),
          field(
            t.runnerAuth,
            h(
              "select",
              {
                value: runnerForm.authType,
                disabled: busy,
                onChange: (event) => setRunnerForm({ ...runnerForm, authType: event.currentTarget.value }),
                style: style.input
              },
              h("option", { value: "key" }, t.runnerAuthKey),
              h("option", { value: "password" }, t.runnerAuthPassword)
            )
          ),
          runnerForm.authType === "key" ? field(
            t.runnerPrivateKey,
            h("textarea", {
              value: runnerForm.privateKey,
              rows: 4,
              placeholder: runnerEditingId ? t.runnerKeepSecret : "-----BEGIN OPENSSH PRIVATE KEY-----",
              disabled: busy,
              onChange: (event) => setRunnerForm({ ...runnerForm, privateKey: event.currentTarget.value }),
              style: { ...style.input, fontFamily: palette.mono, fontSize: "12px" }
            })
          ) : field(
            t.runnerPassword,
            h("input", {
              type: "password",
              value: runnerForm.password,
              disabled: busy,
              placeholder: runnerEditingId ? t.runnerKeepSecret : "",
              onChange: (event) => setRunnerForm({ ...runnerForm, password: event.currentTarget.value }),
              style: style.input
            })
          ),
          field(
            t.runnerWorkdir,
            h("input", {
              value: runnerForm.workdir,
              disabled: busy,
              onChange: (event) => setRunnerForm({ ...runnerForm, workdir: event.currentTarget.value }),
              style: style.input
            })
          ),
          h(
            "div",
            { style: { ...style.docSection, borderTop: `1px solid ${palette.line}`, paddingTop: "10px", marginTop: "10px", marginBottom: "10px" } },
            h("h3", { style: style.docHeading }, t.jumpSection),
            h(
              "label",
              { style: { display: "flex", gap: "6px", alignItems: "center", marginBottom: "8px", fontSize: "13px", cursor: "pointer" } },
              h("input", {
                type: "checkbox",
                style: style.checkbox,
                checked: runnerForm.useJump,
                disabled: busy,
                onChange: (event) => {
                  const useJump = event.currentTarget.checked;
                  setRunnerForm({ ...runnerForm, useJump, ...useJump ? {} : { jumpFingerprint: "" } });
                }
              }),
              t.jumpEnable
            ),
            runnerForm.useJump ? h(
              "div",
              null,
              field(
                t.jumpHost,
                h("input", {
                  value: runnerForm.jumpHost,
                  placeholder: "bastion.example.com",
                  disabled: busy,
                  onChange: (event) => editJumpHost("jumpHost", event.currentTarget.value),
                  style: style.input
                })
              ),
              h(
                "div",
                { style: { display: "flex", gap: "8px", marginBottom: "10px" } },
                h(
                  "label",
                  { style: { flex: "0 0 110px", fontSize: "13px" } },
                  t.jumpPort,
                  h("input", {
                    type: "number",
                    min: 1,
                    max: 65535,
                    value: runnerForm.jumpPort,
                    disabled: busy,
                    onChange: (event) => editJumpHost("jumpPort", event.currentTarget.value),
                    style: style.input
                  })
                ),
                h(
                  "label",
                  { style: { flex: "1 1 auto", fontSize: "13px" } },
                  t.jumpUser,
                  h("input", {
                    value: runnerForm.jumpUsername,
                    disabled: busy,
                    onChange: (event) => setRunnerForm({ ...runnerForm, jumpUsername: event.currentTarget.value }),
                    style: style.input
                  })
                )
              ),
              field(
                t.jumpAuth,
                h(
                  "select",
                  {
                    value: runnerForm.jumpAuthType,
                    disabled: busy,
                    onChange: (event) => setRunnerForm({ ...runnerForm, jumpAuthType: event.currentTarget.value }),
                    style: style.input
                  },
                  h("option", { value: "key" }, t.runnerAuthKey),
                  h("option", { value: "password" }, t.runnerAuthPassword)
                )
              ),
              runnerForm.jumpAuthType === "key" ? field(
                t.jumpPrivateKey,
                h("textarea", {
                  value: runnerForm.jumpPrivateKey,
                  rows: 4,
                  placeholder: runnerEditingId ? t.runnerKeepSecret : "-----BEGIN OPENSSH PRIVATE KEY-----",
                  disabled: busy,
                  onChange: (event) => setRunnerForm({ ...runnerForm, jumpPrivateKey: event.currentTarget.value }),
                  style: { ...style.input, fontFamily: palette.mono, fontSize: "12px" }
                })
              ) : field(
                t.jumpPassword,
                h("input", {
                  type: "password",
                  value: runnerForm.jumpPassword,
                  placeholder: runnerEditingId ? t.runnerKeepSecret : "",
                  disabled: busy,
                  onChange: (event) => setRunnerForm({ ...runnerForm, jumpPassword: event.currentTarget.value }),
                  style: style.input
                })
              ),
              runnerForm.jumpFingerprint ? h("p", { style: { ...style.muted, overflowWrap: "anywhere" } }, `${t.jumpFingerprint}\uFF1A${runnerForm.jumpFingerprint}`) : null,
              h("p", { style: style.muted }, t.jumpHint)
            ) : null
          ),
          runnerForm.fingerprint ? h("p", { style: { ...style.muted, overflowWrap: "anywhere" } }, `${t.runnerFingerprint}\uFF1A${runnerForm.fingerprint}`) : null,
          runnerResult ? h(
            "div",
            {
              style: {
                padding: "8px",
                borderRadius: palette.radiusMd,
                border: `1px solid ${runnerResult.ok ? palette.line : palette.danger}`,
                background: palette.subtle,
                marginBottom: "8px"
              }
            },
            h(
              "p",
              {
                style: {
                  margin: 0,
                  color: runnerResult.ok ? palette.success : palette.danger,
                  fontSize: "12px"
                }
              },
              runnerResult.ok ? `${t.runnerTestOk}${runnerResult.dockerVersion ? ` \xB7 Docker ${runnerResult.dockerVersion}` : ""}` : runnerResult.error ?? t.failed
            ),
            runnerResult.fingerprint ? h("p", { style: { ...style.muted, overflowWrap: "anywhere" } }, `${t.runnerFingerprint}\uFF1A${runnerResult.fingerprint}`) : null,
            runnerResult.jumpFingerprint ? h("p", { style: { ...style.muted, overflowWrap: "anywhere" } }, `${t.jumpFingerprint}\uFF1A${runnerResult.jumpFingerprint}`) : null,
            runnerResult.error && runnerResult.ok ? h("p", { style: { color: palette.warning, fontSize: "12px" } }, runnerResult.error) : null,
            !runnerResult.verified && runnerResult.fingerprint && (!runnerForm.useJump || runnerResult.jumpFingerprint) ? h(
              "div",
              null,
              h("p", { style: { color: palette.warning, fontSize: "12px" } }, t.runnerUnverified),
              h(
                "button",
                {
                  type: "button",
                  disabled: busy,
                  onClick: () => saveRunnerForm(runnerResult.fingerprint, runnerResult.jumpFingerprint)
                },
                t.runnerConfirmFingerprint
              )
            ) : null
          ) : null,
          h(
            "div",
            { style: style.row },
            h("button", { type: "button", disabled: busy, onClick: () => testRunnerForm() }, t.runnerTest),
            h("button", { type: "submit", disabled: busy }, t.runnerSave),
            h("button", { type: "button", disabled: busy, onClick: connectionEditor?.close ?? (() => setPanel(null)) }, t.cancel)
          )
        )
      );
    }
    function runFilterBar() {
      const selectStyle = { ...style.input, width: "auto", minWidth: "140px" };
      const field = (label, node) => h(
        "label",
        { style: { display: "grid", gap: "4px", fontSize: "12px", color: palette.muted } },
        label,
        node
      );
      const hasFilter = Boolean(runFilters.projectId || runFilters.platform || runFilters.state);
      return h(
        "div",
        { style: { ...style.row, gap: "12px", marginBottom: "12px", alignItems: "flex-end" } },
        field(
          t.filterProject,
          h(
            "select",
            {
              value: runFilters.projectId,
              style: selectStyle,
              onChange: (event) => setRunFilter("projectId", event.currentTarget.value)
            },
            h("option", { value: "" }, t.allOption),
            ...projects.map(
              (project) => h("option", { key: project.projectId, value: project.projectId }, `${project.name}\uFF08${project.projectId}\uFF09`)
            )
          )
        ),
        field(
          t.filterPlatform,
          h(
            "select",
            {
              value: runFilters.platform,
              style: selectStyle,
              onChange: (event) => setRunFilter("platform", event.currentTarget.value)
            },
            h("option", { value: "" }, t.allOption),
            ...PLATFORM_ORDER.map(
              (platform) => h("option", { key: platform, value: platform }, platformLabel(t, platform))
            )
          )
        ),
        field(
          t.filterState,
          h(
            "select",
            {
              value: runFilters.state,
              style: selectStyle,
              onChange: (event) => setRunFilter("state", event.currentTarget.value)
            },
            h("option", { value: "" }, t.allOption),
            ...["queued", "running", "succeeded", "failed", "cancelled"].map(
              (state) => h("option", { key: state, value: state }, stateLabel(t, state))
            )
          )
        ),
        hasFilter ? h(
          "button",
          {
            type: "button",
            onClick: () => { setHistoryPage(1); setRunFilters({ projectId: "", platform: "", state: "" }); }
          },
          t.resetFilters
        ) : null
      );
    }
    function runPanel() {
      const run2 = runModal?.run;
      const stoppable = run2 && (["queued", "running"].includes(run2.state) || ["running", "pending", "starting"].includes(run2.deployState));
      const stages = run2?.stages?.map(
        (stage) => h(
          "span",
          { key: stage.name, style: { ...style.pill, color: stateColor(stage.state), borderColor: stateColor(stage.state), background: palette.subtle } },
          `${t[STAGE_LABELS[stage.name]] ?? stage.name}\uFF1A${stateLabel(t, stage.state)}`
        )
      );
      return h(
        "div",
        null,
        runModal?.statusError ? h("p", { role: "alert", style: { color: palette.danger } }, runModal.statusError) : null,
        run2 ? h(
          "div",
          null,
          h(
            "div",
            { style: { ...style.row, marginBottom: "8px" } },
            pill(stateLabel(t, run2.state), runTone(run2)),
            run2.deployState ? pill(
              `\u90E8\u7F72\uFF1A${deployLabel(t, run2.deployState)}`,
              run2.deployState === "failed" ? "bad" : run2.deployState === "running" ? "ok" : "neutral"
            ) : null,
            run2.platform ? pill(platformLabel(t, run2.platform), "neutral") : null,
            stoppable ? h(
              "button",
              { type: "button", disabled: busy || operation !== null, onClick: () => stopRun(run2.runId) },
              run2.state === "succeeded" ? t.stopDeploy : t.stopRun
            ) : null,
            h("button", { type: "button", disabled: busy, onClick: () => void refreshRunNow(run2.runId) }, t.refreshLogs)
          ),
          h("div", { style: { ...style.muted, marginBottom: "6px" } }, t.runModalHint),
          h("div", { style: { ...style.row, marginBottom: "8px" } }, ...stages),
          h(
            "div",
            { style: { ...style.muted, display: "grid", gap: "3px", marginBottom: "8px" } },
            h("span", null, `${t.runProject}\uFF1A${run2.projectName ?? runModal?.projectName ?? ""}\uFF08${run2.projectId}\uFF09`),
            h("span", null, `${t.runState}\uFF1A${stateLabel(t, run2.state)} \xB7 ${t.runPlatform}\uFF1A${platformLabel(t, run2.platform)}`),
            h("span", null, `${t.triggerLabel}\uFF1A${triggerLabel(t, run2.trigger)}`),
            run2.createdAt ? h("span", null, `${t.createdAt}\uFF1A${formatWhen(run2.createdAt)}`) : null,
            run2.finishedAt ? h("span", null, `${t.finishedAt}\uFF1A${formatWhen(run2.finishedAt)}`) : null,
            run2.commitSha ? h("span", { style: style.mono }, `${t.runCommit}\uFF1A${run2.commitSha}`) : null,
            run2.imageTag ? h("span", { style: style.mono }, `${t.runImage}\uFF1A${run2.imageTag}`) : null,
            run2.runnerName ? h("span", null, `${t.runRunner}\uFF1A${run2.runnerName}`) : null,
            run2.endpointUrl ? h("span", { style: style.mono }, `${t.runEndpoint}\uFF1A${run2.endpointUrl}`) : null
          ),
          run2.error ? h(
            "div",
            { style: style.dangerBox },
            h("strong", null, `${t.runError}\uFF1A`),
            h("div", { style: { marginTop: "4px", overflowWrap: "anywhere" } }, run2.error),
            run2.platform === "cloud" ? h("div", { style: { marginTop: "6px", color: palette.muted } }, `${DEPLOY_FAILURE_HINT}`) : null
          ) : null
        ) : h("p", { style: style.muted }, t.loading),
        h(
          "h3",
          { style: { ...style.docHeading, marginTop: "14px" } },
          `${t.runLogs}${run2?.createdAt ? ` \xB7 ${formatWhen(run2.createdAt)}` : ""}`
        ),
        h(
          "pre",
          { style: style.pre },
          runModal?.logsLoading ? t.logsLoading : runModal?.lines?.length ? runModal.lines.join("\n") : t.noLogs
        ),
        h(
          "div",
          { style: style.row },
          h("button", { type: "button", disabled: busy, onClick: () => refreshRunNow(runModal?.runId) }, t.refreshLogs),
          h("button", { type: "button", onClick: () => setRunModal(null) }, t.close)
        )
      );
    }
    function refreshRunNow() {
      setRunModal((previous) => previous && { ...previous, lines: [], logsLoading: true, statusError: "" });
      setRunRefresh((value) => value + 1);
    }
    function deletePanel() {
      if (!deleteDialog) return null;
      const { project, confirmName, error: dialogError, canLocalOnly } = deleteDialog;
      return modal(
        `${t.deleteProject} \xB7 ${project.name}`,
        h(
          "div",
          null,
          h("p", { style: style.dangerBox }, t.deleteWarn),
          h(
            "label",
            { style: style.field },
            t.confirmName,
            h("input", {
              value: confirmName,
              disabled: busy || operation !== null,
              onChange: (event) => setDeleteDialog({ ...deleteDialog, confirmName: event.currentTarget.value, error: "", canLocalOnly: false }),
              style: style.input
            })
          ),
          dialogError ? h("p", { role: "alert", style: { color: palette.danger } }, dialogError) : null,
          canLocalOnly ? h(
            "div",
            null,
            h("p", { style: style.dangerBox }, t.deleteLocalOnlyWarn),
            h(
              "button",
              {
                type: "button",
                disabled: busy || operation !== null || confirmName.trim() !== project.name,
                onClick: () => confirmDelete(true)
              },
              t.deleteLocalOnly
            )
          ) : null,
          h(
            "div",
            { style: style.row },
            h(
              "button",
              {
                type: "button",
                disabled: busy || operation !== null || confirmName.trim() !== project.name,
                onClick: () => confirmDelete(false)
              },
              t.deleteProject
            ),
            h("button", { type: "button", onClick: () => setDeleteDialog(null) }, t.cancel)
          )
        ),
        () => setDeleteDialog(null)
      );
    }
    const allRuns = React.useMemo(() => {
      if (view !== "runs") return [];
      const rows = [];
      for (const project of projects) {
        const list = Array.isArray(project.runs) ? project.runs : [];
        for (const run2 of list) {
          rows.push({ ...run2, projectId: project.projectId, projectName: project.name });
        }
      }
      return rows.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    }, [projects, view]);
    const filteredRuns = allRuns.filter(
      (run2) => (!runFilters.projectId || run2.projectId === runFilters.projectId) && (!runFilters.platform || run2.platform === runFilters.platform) && (!runFilters.state || run2.state === runFilters.state)
    );
    if (connectionEditor) return h("section", { "aria-label": t.runners },
      error ? h("p", { role: "alert", style: { color: palette.danger } }, error) : null,
      busy && !runnerEditingId && connectionEditor.id ? h("p", { role: "status" }, t.loading) :
        connectionEditor.id && !runnerEditingId ? h("p", { role: "alert" }, runnerError || t.runnerNone) : runnerPanel()
    );
    const problems = [
      notice && h("p", { key: "notice", role: "status", className: "cicd-workflow-muted" }, notice),
      error && h("p", { key: "error", role: "alert", className: "cicd-workflow-error" }, error)
    ];
    const projectsView = view === "projects";
    const title = projectsView ? t.projectListTitle : t.runHistory;
    const content = projectsView ? h(
      "div", { className: "cicd-workflow-content" },
      configStatus?.localReady ? h("small", null, configStatus.local.workspaceRoot) : null,
      busy && projects.length === 0 ? h("p", { role: "status" }, t.loading) :
        projects.length === 0 ? h("p", { className: "cicd-workflow-muted" }, t.empty) :
          projects.map((project) => projectCard(project))
    ) : h(
      "div", { className: "cicd-workflow-content" },
      allRuns.length > 0 ? runFilterBar() : null,
      filteredRuns.length ? runHistoryList(filteredRuns.slice(0, historyPage * 20)) :
        h("p", { className: "cicd-workflow-muted", role: busy ? "status" : void 0 }, busy ? t.loading : allRuns.length > 0 ? t.noFilteredRuns : t.noRunHistory),
      filteredRuns.length > historyPage * 20 ? h(
        "div", { className: "cicd-workflow-actions" },
        h(Button, { onClick: () => setHistoryPage((page) => page + 1) }, t.moreRuns)
      ) : null
    );
    return h(
      "section",
      { "aria-label": title, className: "cicd-workflow-panel" },
      h(
        "div", { className: "cicd-workflow-heading" },
        h("h2", null, title),
        h(
          "div", { className: "cicd-workflow-actions" },
          h(Button, { appearance: "ghost", disabled: busy, onClick: refreshNow }, t.refresh),
          projectsView ? h(Button, { appearance: "ghost", disabled: busy || !!operation, onClick: () => openLocalSettings() }, t.configureLocal) : null,
          projectsView ? h(Button, { appearance: "primary", disabled: busy || !!operation, onClick: openCreate }, t.addProject) : null
        )
      ),
      problems,
      content,
      panel === "create" ? modal(t.addProject, createProjectForm(), () => setPanel(null)) : null,
      panel === "settings-local" ? modal(t.settingsLocal, localSettingsPanel(), () => setPanel(returnToCreate ? "create" : null)) : null,
      runModal ? modal(`${t.runTitle} \xB7 ${runModal.run?.projectName ?? runModal.projectName ?? ""}`, runPanel(), () => {
        setRunModal(null);
        void refreshAll();
      }, true) : null,
      deletePanel()
    );
  }
  ctx.homeEntries.register({
    id: "cicd",
    icon: "plugin",
    titleKey: "CI/CD",
    order: 40,
    placement: "secondary",
    component: CicdPage
  });
}
export {
  apply
};
