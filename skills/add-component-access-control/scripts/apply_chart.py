#!/usr/bin/env python3
"""Add the access settings to the Helm chart of an ODA Component.

    python apply_chart.py --chart charts/<Component> --api <name> [--api <name> ...]
                          [--no-listener] [--dry-run]

<name> is the end of the deployment's "impl" label: "partymanagementapi" for
"impl: {{.Release.Name}}-partymanagementapi". Name every API that checks tokens. The metrics
service listens to the first one, as the initialization Job registers it; --no-listener leaves
that out. The chart is one that create-oda-component writes. The script:

1. adds templates/_authorization.tpl and templates/networkpolicy-rolemanagement.yaml, and
   security.authorization to values.yaml (off by default);
2. gives the APIs and the TMF672 API their settings, and probes /healthz, which needs no token;
3. adds the internal, read-only Service of the TMF672 API;
4. makes every NodePort Service ClusterIP when access is enforced;
5. leaves out the two initialization Jobs when access is enforced, because they have no token,
   and declares their roles in the Component instead.

If a place for an edit is missing, it says which and changes nothing. A second run changes nothing.
It does not change images or versions.
"""
import argparse
import re
import sys
from pathlib import Path

import yaml

TEMPLATES = Path(__file__).resolve().parent.parent / "templates" / "chart"


class CannotApply(Exception):
    pass


def replace(text, pattern, new, where):
    """Replaces the first match. "new" gets the match and gives the text."""
    out, n = re.subn(pattern, new, text, count=1)
    if not n:
        raise CannotApply(where)
    return out


def edit_values(s):
    if re.search(r"^  authorization:", s, re.M):
        return s
    block = (TEMPLATES / "values-authorization.yaml").read_text(encoding="utf-8")
    return replace(s, r"(?m)^security:[^\n]*\n(?:  [^\n]*\n)*?  canvasSystemRole:[^\n]*\n", lambda m: m[0] + block,
                   "values.yaml: security.canvasSystemRole")


def edit_api(s, chart, name, listener):
    if "authorizationEnv" in s:
        return s
    env = (f'        {{{{- if ne (include "{chart}.authorizationMode" .) "off" }}}}\n'
           f'        {{{{- include "{chart}.authorizationEnv" . | nindent 8 }}}}\n'
           f'        {{{{- include "{chart}.permissionsEnv" . | nindent 8 }}}}\n')
    if listener:
        env += ("        - name: INTERNAL_LISTENER_URL\n"
                "          value: http://{{.Release.Name}}-{{.Values.component.name}}-sm:4000/listener\n")
    env += "        {{- end }}\n"
    s = replace(s, r"        imagePullPolicy:", lambda m: env + m[0], f"the deployment of {name}: imagePullPolicy after env")
    return replace(s, r"(startupProbe:\s*\n\s*httpGet:\s*\n\s*path: )[^\n]*", lambda m: m[1] + "/healthz",
                   f"the deployment of {name}: startupProbe.httpGet.path")


def edit_role_deployment(s, chart):
    if "INTERNAL_PORT" in s:
        return s
    where = "deployment-rolemanagement.yaml: "
    if "permissionspecapi" not in s or not re.search(r"\{\{- if \.Values\.permissionspec\.enabled \}\}", s):
        raise CannotApply(where + "the permissionspec.enabled branch must come first")
    first, sep, rest = s.partition("\n{{- else }}")
    first = replace(first, r"\{\{- if \.Values\.permissionspec\.enabled \}\}",
                    lambda m: f'{{{{- $mode := include "{chart}.authorizationMode" . }}}}\n' + m[0], where)
    first = replace(first, r"        imagePullPolicy:", lambda m: (
        '        {{- if ne $mode "off" }}\n'
        f'        {{{{- include "{chart}.authorizationEnv" . | nindent 8 }}}}\n'
        "        - name: AUTHORIZATION_ADMIN_ROLE\n"
        "          value: {{ .Values.security.authorization.administratorRole | quote }}\n"
        "        - name: INTERNAL_PORT\n"
        '          value: "8081"\n'
        "        {{- end }}\n") + m[0], where + "imagePullPolicy after env")
    first = replace(first, r"          containerPort: 8080\n", lambda m: m[0] + (
        '        {{- if ne $mode "off" }}\n'
        "        - name: internal\n"
        "          containerPort: 8081\n"
        "        {{- end }}\n"), where + "containerPort: 8080")
    first = replace(first, r"(startupProbe:\s*\n\s*httpGet:\s*\n\s*path: [^\n]*\n\s*port: )8080",
                    lambda m: m[1] + '{{ if eq $mode "off" }}8080{{ else }}internal{{ end }}', where + "startupProbe.httpGet.port")
    return first + sep + rest


def edit_role_service(s, chart):
    if "permissionspecapi-internal" in s:
        return s
    internal = f"""{{{{- if ne (include "{chart}.authorizationMode" .) "off" }}}}
---
# Lets the component's own APIs read the permission sets without a token. It cannot change them,
# and it is not one of the component's exposed APIs, so the gateway has no route to it.
apiVersion: v1
kind: Service
metadata:
  name: {{{{.Release.Name}}}}-permissionspecapi-internal
  labels:
    app: {{{{.Release.Name}}}}-{{{{.Values.component.name}}}}
    oda.tmforum.org/componentName: {{{{.Release.Name}}}}-{{{{.Values.component.name}}}}
spec:
  ports:
  - port: 8081
    targetPort: internal
    name: http-{{{{.Release.Name}}}}-permissionspecapi-internal
  type: ClusterIP
  selector:
    impl: {{{{.Release.Name}}}}-permissionspecapi
{{{{- end }}}}
"""
    return replace(s, r"    impl: \{\{\s*\.Release\.Name\s*\}\}-permissionspecapi\n", lambda m: m[0] + internal,
                   "service-rolemanagement.yaml: the selector of permissionspecapi")


def edit_job(s, chart, reason):
    if "authorizationMode" in s:
        return s
    return (f"{{{{- /* {reason} */ -}}}}\n"
            f'{{{{- if ne (include "{chart}.authorizationMode" .) "enforce" }}}}\n' + s.rstrip("\n") + "\n{{- end }}\n")


def edit_component(s, chart):
    if "componentRole:" in s:
        if "authorizationMode" in s:
            return s
        raise CannotApply("the Component already has a componentRole. Add the canvas and administrator roles to it by hand (references/chart.md)")
    roles = f"""    {{{{- if eq (include "{chart}.authorizationMode" .) "enforce" }}}}
    # The TMF672 API needs a token now, so these roles cannot be created through it at installation
    componentRole:
    - name: {{{{ .Values.security.canvasSystemRole }}}}
      description: The role of the Canvas
    - name: {{{{ required "security.authorization.administratorRole is required" .Values.security.authorization.administratorRole }}}}
      description: May read and change the permission sets of every role
    {{{{- end }}}}
"""
    return replace(s, r"    canvasSystemRole:[^\n]*\n", lambda m: m[0] + roles, "the Component: securityFunction.canvasSystemRole")


def apply(folder: Path, apis, listener=True, dry_run=False):
    folder = Path(folder)
    if not (folder / "Chart.yaml").exists():
        raise CannotApply(f"{folder} is not a Helm chart")
    chart = yaml.safe_load((folder / "Chart.yaml").read_text(encoding="utf-8"))["name"]
    files = {f.relative_to(folder).as_posix(): f.read_text(encoding="utf-8")
             for f in [folder / "values.yaml", *sorted((folder / "templates").glob("*.yaml"))]}
    before, notes = dict(files), []

    def only(what, matches):
        if len(matches) != 1:
            raise CannotApply(f"{what} (found {len(matches)} files)")
        return matches[0]

    for i, name in enumerate(apis):
        label = re.compile(r"impl: \{\{\s*\.Release\.Name\s*\}\}-" + re.escape(name) + r"\s*$", re.M)
        rel = only(f"the deployment of {name}", [r for r, s in files.items() if re.search(r"^kind: Deployment", s, re.M) and label.search(s)])
        files[rel] = edit_api(files[rel], chart, name, listener and i == 0)
    for rel, edit in (("templates/deployment-rolemanagement.yaml", edit_role_deployment),
                      ("templates/service-rolemanagement.yaml", edit_role_service)):
        if rel not in files:
            raise CannotApply(f"there is no {rel}")
        files[rel] = edit(files[rel], chart)
    rel = only("the Component", [r for r, s in files.items() if re.search(r"^kind: Component", s, re.M)])
    files[rel] = edit_component(files[rel], chart)
    files["values.yaml"] = edit_values(files["values.yaml"])

    for rel, s in list(files.items()):
        if re.search(r"^kind: Service\s*$", s, re.M):
            files[rel] = re.sub(r"type: NodePort", f'type: {{{{ include "{chart}.serviceType" . }}}}', s)
        if re.search(r"^kind: (?:Job|CronJob)\s*$", s, re.M) and "authorizationMode" not in s:
            if "roleinitialization" in s:
                files[rel] = edit_job(s, chart, "The job creates the Canvas role without a token. When access is enforced, the Component declares that role instead.")
            elif re.search(r"\.Values\.initialization\.image", s) and listener:
                files[rel] = edit_job(s, chart, "The job registers the metrics listener without a token. When access is enforced, the API is configured with that listener instead.")
            else:
                notes.append(f"{rel} is a Job that this script does not know. If it calls an API, it needs a token when access is enforced")

    others = {m for r, s in files.items() if re.search(r"^kind: Deployment", s, re.M)
              for m in re.findall(r"^\s+impl: \{\{\s*\.Release\.Name\s*\}\}-(\S+)\s*$", s, re.M)}
    for name in sorted(others - set(apis) - {"permissionspecapi", "partyroleapi", "mongodb", "metricsapi"}):
        notes.append(f"{name} was not named, so it does not check tokens. Say so in the README, or name it")

    selectors = "\n".join("    - podSelector:\n        matchLabels:\n          impl: {{.Release.Name}}-" + a for a in apis)
    for name in ("_authorization.tpl", "networkpolicy-rolemanagement.yaml"):
        s = (TEMPLATES / name).read_text(encoding="utf-8").replace("@@CHART@@", chart).replace("    # @@APIS@@", selectors)
        path = folder / "templates" / name
        if not path.exists() or name.startswith("network"):
            files[f"templates/{name}"] = s
            before[f"templates/{name}"] = path.read_text(encoding="utf-8") if path.exists() else None

    image = re.search(r"(?m)^permissionspec:[^\n]*\n(?:[ #][^\n]*\n)*?  image: (\S+)", files["values.yaml"])
    notes.append(f"the TMF672 image is {image[1] if image else 'not in values.yaml'}. It must be a build that checks tokens (references/chart.md)")
    changed = sorted(r for r, s in files.items() if s != before.get(r))
    if not dry_run:
        for rel in changed:
            (folder / rel).write_text(files[rel], encoding="utf-8", newline="\n")
    return changed, notes


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--chart", required=True, type=Path)
    p.add_argument("--api", required=True, action="append", dest="apis")
    p.add_argument("--no-listener", action="store_true", help="the component has no metrics service that listens to its events")
    p.add_argument("--dry-run", action="store_true")
    a = p.parse_args(argv)
    try:
        changed, notes = apply(a.chart, a.apis, not a.no_listener, a.dry_run)
    except CannotApply as e:
        print(f"not applied, nothing changed: {e}", file=sys.stderr)
        return 1
    print(("would change" if a.dry_run else "changed") + f" {len(changed)} files" + "".join(f"\n  {c}" for c in changed))
    print("Check:" + "".join(f"\n  {n}" for n in notes))
    return 0


if __name__ == "__main__":
    sys.exit(main())
