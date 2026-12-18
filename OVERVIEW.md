Shows the budget and limits of your UCSD TritonAI API key in Paseo Usage.

The plugin adds a TritonAI source to Usage. Its card shows one budget bar: the key's budget window with the percent spent and the reset time. Below it, detail lines give the spend against the budget in US dollars, and the key's requests-per-minute and parallel-request limits. Pi sessions that run on a `tritonai/` model also show the card in the agent popover.

## Setup

Set the `TRITONAI_API_KEY` environment variable to your TritonAI API key in the environment where the Paseo daemon starts, then restart the daemon. Without it the source lists no account. If the key is rejected, Usage reports that the key was rejected.

## What it reads and sends

The plugin reads `TRITONAI_API_KEY` from the daemon's environment. It sends the key as a bearer token in a request to `https://tritonai-api.ucsd.edu/key/info` and reads the budget, spend and limits from the response. The address is fixed and cannot be changed. The key is not stored, logged or shown; Usage identifies the account by a hash of it. When the gateway returns a `Retry-After` header, Paseo waits that long before asking again.

This is an unofficial plugin and is not affiliated with UCSD.
