---
name: smart-locate
version: 1.0.0
category: capability
description: The standard search order for finding files / templates / models / configs / logs — check the known roots first, then search within a bounded directory, and only then allow a full-disk scan with brakes. Avoid bare find / getting stuck on external drives.
---

# Smart Locate

For any "where is this file" question: workflow templates, model weights, configs, logs, scripts.

## Hard Rules

Do not start with `find /`. A full-disk scan on a machine with large drives mounted (`/media`, `/mnt`, network shares) runs for minutes to tens of minutes, the process enters `D` state (uninterruptible IO), and the UI just shows "stuck" while it is actually spinning and burning disk.

## Four-Step Order (in order; only fall through when the previous step fails)

1. **Guess the root and ls it**: start from the project root / data root you already know.

   ```bash
   ls <root>; ls <root>/models; ls <root>/user/default/workflows
   ```

   Nine times out of ten this step already finds it.

2. **Bounded recursive search**: pick the shortest unique fragment as the keyword (`*minimax*`, not `*minimax_h3_video_vae_fp16*`).

   ```bash
   find <known-root> -maxdepth 4 -name "*keyword*" 2>/dev/null | head -20
   ```

3. **Indexes / fast tools**: `locate <keyword>` (use it if available, orders of magnitude faster than find), `fd <keyword>`, `rg --files | rg <keyword>`.

4. **Fall back to a full-disk scan, always with brakes**:

   ```bash
   timeout 60 find / -maxdepth 6 \
     \( -path /proc -o -path /sys -o -path /dev -o -path /media -o -path /mnt \) -prune -o \
     -name "*keyword*" -print 2>/dev/null | head -20
   ```

   When it times out, stop: do not re-run the same command; narrow the keyword or adjust `-maxdepth` instead.

## Anti-Examples (any of these is a failure signal — stop and change method)

- Bare `find /`: no `-maxdepth`, no `timeout`
- `grep -r /`, `rg <keyword> /`: full-disk text search
- `du -sh /`, `tar` / `rsync` over the whole disk
- Running the same search command a third time

## Judging a Stall

If a command has produced nothing for over 60s and the process is in `D` state, it is almost certainly walking external or network drives. Don't wait: kill it and start again from step 1.

## After Finding It

Write the **actual path** back into the task context or the relevant skill/knowledge, so the next task of the same kind starts from the root in step 1 instead of searching again.
