# CI/CD

The CI/CD plugin lets you **build, test and deploy** code from AGH and turn a project into a reachable service.

It focuses on two primary run paths:

- **Local build** — uses Docker Desktop on the AGH machine, best for local development, integration checks and quick verification.
- **SSH Runner build** — runs the build and deployment on a Linux host with Docker over SSH, best for shared build machines or long-lived test environments.

DevOps platform access is an optional supplement for teams that already manage repositories and quotas there; local and SSH Runner workflows work fully without it.

After installing and enabling the plugin from the marketplace, a **CI/CD** entry appears in the left navigation. The page has five tabs:

1. **Workflow management** — create, edit and run release workflows.
2. **My services** — inspect deployed services and start, stop or read their container logs.
3. **Run history** — review past runs, their state, logs and results.
4. **Configuration and environments** — manage project, build, image storage and deployment configurations plus SSH servers.
5. **Platform access** — configure an optional DevOps platform connection and view quotas.

## 1. Install and prepare

### Install the plugin

Search for CI/CD in the AGH plugin marketplace and install it. Enable the plugin; if prompted to approve the UI or restart the service, follow the prompt. Open a new chat after enabling so the Agent picks up the current capabilities.

### Prepare the runtime

- **Local build**: Docker Desktop must be installed and running on the AGH machine.
- **SSH Runner build**: prepare a Linux host reachable over SSH with Docker installed. JumpServer special-username direct access and a regular ProxyJump bastion are both supported.
- **Project code**: the project root needs a `Dockerfile`. To run tests automatically after building, add the optional pipeline file `.sxdevops/pipeline.yml` (also supports `.aisici.yml` / `.cnb.yml`):

```yaml
version: 1
test:
  script: test -f README.md
  timeout_seconds: 300
build:
  timeout_seconds: 900
```

Replace `test.script` with the project's real test command. The pipeline file is versioned with the project and is not edited in the page.

Application containers need to follow these conventions:

- Listen on the port from the `PORT` environment variable (default `8080`).
- Run as a non-root user, for example `USER 10001`.
- Use relative asset paths.
- Become ready within 10 minutes.

### Save the four configurations

Open **Configuration and environments** and save four separate configurations:

| Configuration | Purpose | Key fields |
| --- | --- | --- |
| **Project** | Select the code source | Full local directory, or a GitHub repository URL with branch or tag |
| **Build** | Select machine, Dockerfile and build directory | Machine, Dockerfile path, build context; a saved project lets you check the Dockerfile first |
| **Image storage** | Where the built image is kept | Local Docker, SSH server Docker or a registry |
| **Deployment** | Where and how the app is deployed | Machine, bind address, exposed port, container port, optional access URL and health-check path |

**Machine management** lists the local machine by default; add SSH servers with **Add SSH server**, test the connection and confirm the host fingerprint before saving. Saving configurations or switching the build, storage or deployment machine triggers a Docker check on the target.

### Create and run a workflow

In **Workflow management**, click **New workflow**, enter a name and select the saved project, build, image storage and deployment configurations. Save, then click **Run workflow**. After validation the workflow starts; missing Dockerfiles, build directories or incomplete configurations are reported on the page.

## 2. Workflow management

- **Create and edit**: a workflow combines a project, build, image storage and deployment configuration. You can rename it or change configurations at any time.
- **Search**: filter workflows by name in the left list.
- **Run workflow**: the current configuration and Dockerfile are checked before running; while running, progress and stage logs are shown and the run can be stopped from its details.
- **Latest run**: the workflow details show the latest run state and time, with a shortcut to open that run.
- **Delete**: before deleting a workflow, the page checks whether it is still in use. If referenced, the references are listed and deletion is blocked until you unlink the configuration or finish the related run. Deleting only removes local configuration records; deployed containers keep running.

A workflow run proceeds through these stages: **Fetch source → Build image → Test (optional) → Store image → Deploy**.

The run details show state, start and end times, per-stage logs, build details (source, commit, image, deployed container), access URL and the current deployment state. While a run is still active, **Stop run** aborts the in-flight build or deployment; to stop an already deployed service, use **My services**.

## 3. My services

**My services** lists the current deployed service for each deployment environment:

- **State**: running, stopped or container missing.
- **Details**: workflow, access URL, container name, deployment and stop times.

Available actions:

- **View logs**: opens a container log dialog that reads container output (docker logs), with 200 / 500 / 1000 recent lines and a refresh button. Logs remain readable while a stopped container still exists.
- **Stop service**: after confirmation, stops the container (docker stop). The container and image are kept so the service can be started again; configuration records are not deleted.
- **Start service**: starts a stopped container again (docker start). If the deployment configuration defines a health-check path, the plugin briefly waits for readiness.
- **Refresh**: the refresh button in the corner checks live container state, so external starts or stops are reflected after clicking it.

Notes:

- If the container is missing (for example removed manually), it cannot be started or read logs from; run the workflow deployment again.
- A deployment environment tracks its latest deployment record; deploying the same workflow again replaces its previous container. Give different applications their own deployment configuration or port to avoid conflicts.
- Deleting configurations or workflows in the page does not stop deployed containers; use **Stop service** to stop a service.

## 4. Run history

- Keeps the history of workflow runs, showing the latest 20 records by default and allowing filtering by workflow.
- Each row shows the run state (running, succeeded, failed, etc.) and start time; **View details** opens stage progress, per-stage logs, build and deployment information and the access URL.
- Active runs can be cancelled with **Stop run**, which aborts the in-flight build or deployment. It does not stop an already deployed service — use **My services** for that.
- The run details also show the current deployment state of that environment.

## 5. Configuration and environments

- **Project configuration**: code source (local directory or GitHub repository with branch/tag).
- **Build configuration**: build machine, build directory and Dockerfile path.
- **Image storage configuration**: keep images in local Docker or on an SSH server, or push to a registry (a registry prefix is required for registry mode).
- **Deployment configuration**: deployment machine, bind address (`127.0.0.1` or `0.0.0.0`), exposed port, container port, and optional access URL and health-check path.
- **Machine management**: lists local Docker and added SSH servers; checking Docker availability and adding, editing, testing and deleting SSH servers.

When adding an SSH server, provide its name, host, SSH port, username, private key or password, and remote working directory (such as `/tmp/agh-runner`). **Test connection** displays the host fingerprint; after you confirm and save it, every later connection must match it. Credentials are stored by the plugin and never shown back.

Two bastion paths are supported for reaching a Runner:

- **JumpServer special username**: set the host to the JumpServer address, the port to the Koko port (usually 2222), the username to `jumpserver-user@asset-user@asset-ip@jumpserver-host`, and the password or key to the JumpServer account credentials.
- **Regular jump host**: enable **Reach the runner through a jump host (ProxyJump)** and fill in the jump host address, port, user and credentials; both jump host and Runner fingerprints are verified.

Deleting a configuration or SSH server checks for workflow references first; when references exist they are listed and deletion is blocked until you unlink them or finish the related run. Deletion only removes local configuration records; deployed containers keep running.

## 6. Platform access (optional)

If your team uses a DevOps platform, configure the connection and view quotas on the **Platform access** tab. Local and SSH Runner workflows work without it.

To get a personal API token, sign in at **https://sxdevops.aisi-devops.com**, open the avatar menu in the top-right corner and choose **Personal API Token**, then create and copy a token.

Fields:

- Platform URL (default `https://aicloud.agnes-ai.cn`);
- Platform account;
- Personal API token (leave blank when editing to keep the saved token);
- Registry address (optional).

Each profile stores one connection. Saved connections can be edited or checked with **View quota** to see repository, build concurrency and deployment replica usage. The token is stored by the plugin and never returned to the page or tools.

## 7. Using CI/CD in chat

With CI/CD enabled, open a new chat and use natural language, for example:

- "Run the saved workflow named Local Docker Smoke Test" — executes the full build and deploy flow with its saved configurations.
- "Only build the image for Local Docker Smoke Test" — fetches source, builds and stores the image.
- "Deploy nginx:alpine using the deployment settings of Local Docker Smoke Test" — deploys an existing image.
- "List the deployed services" / "Show the service state for the local environment".
- "Stop the Local Deployment service" / "Start the Local Deployment service".
- "Show recent container logs for the Local Deployment service".
- "Create a project / build / deployment configuration or a workflow", or update and delete existing ones.

Confirmation rules in chat:

- **Read-only queries** (lists, status, logs, quota, preflight, etc.) need no approval.
- **Ordinary writes** (saving configurations, running workflows, starting a stopped service, etc.) are approved per call under standard permissions and auto-approved in Full access sessions.
- **Stopping a deployed service** always requires a separate person confirmation on every call, even in Full access sessions.
- **Deleting a configuration or workflow** is blocked while referenced; deletion requires approval, then a person must type the exact current name in a question form within 60 seconds. Nothing is deleted on mismatch or timeout.
- Adding or editing SSH servers and DevOps platform credentials remains page-only; chat provides read-only queries and quota.
- Conversations opened before a plugin update may still use the previous tool set — start a new chat.

## 8. Troubleshooting

- **Local Docker unavailable**: start Docker Desktop and retry; on a Runner, confirm Docker is installed and the user can run it.
- **Dockerfile or build directory not found**: make sure the project root contains a `Dockerfile` and check the Dockerfile path and build context in the build configuration.
- **SSH server unavailable or fingerprint not confirmed**: test the connection in **Configuration and environments → Machine management** and confirm the host fingerprint; changing the address or credentials requires confirming again.
- **A run says a task is already in progress**: one Runner executes one run at a time; wait for it to finish or use another Runner.
- **Service shows stopped or container missing**: a stopped service can be started again with **Start service**; a missing container requires running the workflow deployment again.
- **State does not change after refresh**: refresh checks live container state; if the deployment host is offline, the previous state is kept.
- **DevOps platform returns 401/403**: check the platform URL, account and personal API token, and whether the account has platform permissions.
- **CI/CD capabilities are missing or fail in chat**: after a plugin update, start a new chat.
