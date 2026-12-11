# Docker

Test containers for clashtui. Supports multiple Linux targets via `--target` / `-t`.

> These are **development** images. They are not started with `--privileged`,
> have no default password, and do not install/route TUN by default. TUN
> requires the explicit `--tun` flag (or equivalent `--cap-add`/`--device`),
> and is intended for a disposable dev container only.

## Targets

| Target   | Base            | Init system | Service controller |
|----------|-----------------|-------------|---------------------|
| `alpine` | Alpine 3.22     | OpenRC      | `openrc`            |
| `debian` | Debian 13 (Trixie) | systemd   | `systemd`           |

## Usage

All commands accept `-t <target>` (default: `alpine`).

```bash
# Build images
./dockers/manage.py -t alpine build
./dockers/manage.py -t debian build

# Start container (detached, mounts project at /workspace/clashtui)
./dockers/manage.py -t alpine start
./dockers/manage.py -t debian start

# Opt in to TUN (adds NET_ADMIN/NET_RAW and /dev/net/tun; never default)
./dockers/manage.py -t debian start --tun

# Open a shell in the container
./dockers/manage.py -t debian shell

# Show container status (all targets)
./dockers/manage.py status

# Show logs
./dockers/manage.py -t debian logs         # One-shot
./dockers/manage.py -t debian logs -f      # Follow

# Stop and remove the container
./dockers/manage.py -t debian stop

# Stop container and remove image
./dockers/manage.py -t debian clean --image
```

The script can run from any directory. It locates the project root by searching upwards for `packages/clashtui/package.json`.
The images include Node.js and npm; the project is mounted at `/workspace/clashtui` (or the path shown by `start`).
