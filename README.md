# paseo-tritonai-usage

An unofficial [Paseo](https://paseo.sh) plugin that shows the budget and limits of a UCSD TritonAI API key in Usage. It is not affiliated with UCSD.

The plugin queries `https://tritonai-api.ucsd.edu/key/info` with `TRITONAI_API_KEY` and reports the budget window, the spend in US dollars, the requests-per-minute limit and the parallel-request limit. See [OVERVIEW.md](OVERVIEW.md) for details.

## Install

```sh
paseo plugin install npm:paseo-tritonai-usage
```

Then set `TRITONAI_API_KEY` in the environment of the Paseo daemon and restart it.

## Development

```
npm install
npm run typecheck
```

## License

MIT
