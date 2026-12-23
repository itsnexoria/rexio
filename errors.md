# Claude bug-fix handoff: rexio

Project: `/home/willem/Desktop/Work/Projects/rexio`  
Stack: Electron Roblox account manager (JavaScript)

## Findings from the initial pass

No specific defect has been confirmed and recorded yet. Treat this as a request to audit the code and report reproducible bugs; do not assume the focus areas below are known defects.

## Audit focus

Prioritize: Account/cookie import and secure storage; backup/restore integrity; macro validation and playback cleanup; hotkey/input safety; Roblox API errors and rate limits; IPC validation.

## Instructions

1. Inspect the implementation and existing CI/check scripts before changing code. Follow the project's documented behavior and conventions.
2. Identify concrete bugs with file/line references and a short reproduction or reasoning. Ignore style-only suggestions and speculative concerns.
3. Fix confirmed bugs with the smallest safe changes. Add or update focused regression tests where the project already has a test setup.
4. Run the relevant existing checks/tests and report their exact results. Do not remove features or change intended behavior to make a check pass.
5. If no bug is confirmed, leave the code unchanged and report what areas/checks you reviewed and what remains uncertain.

Do not treat this handoff file as a code change request to rewrite the project. Start by auditing the repository as it is.
