<!-- Never paste emails, resumes, API keys or app passwords. Pull requests are public. -->

## What and why

<!-- What this changes, and the problem it solves. Link the issue or OpenSpec change if there is one. -->

## How it was tested

<!-- Which tests you added or ran. UI changes: a screenshot with fictional data only. -->

## Checklist

- [ ] `cargo test` and `cargo clippy --all-targets` pass
- [ ] `scripts/check-frontend-dist.sh` passes (if `frontend/` changed), and `frontend/dist` is rebuilt and committed
- [ ] `python3 scripts/check-personal-data.py` passes; examples use the fictional profile (Jordan Sample, `example.com`)
- [ ] `scripts/notices.sh` was run if a dependency changed
- [ ] Every commit has a `Signed-off-by:` line (`git commit -s`, see CONTRIBUTING.md)
- [ ] Never paste emails, resumes, API keys or app passwords.
