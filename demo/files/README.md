# pebblecast

A tiny server that turns a folder of audio files into a podcast feed.

[![tests](https://ci.example.com/pebblecast/badge.svg)](https://ci.example.com/pebblecast)

## Install

```sh
git clone https://git.example.com/pebblecast/pebblecast.git
cd pebblecast
make install
```

## Use

```sh
pebblecast --port 8080 ~/Recordings
```

Then open `http://localhost:8080/feed.xml` in a podcast app. New files show up within a minute.

| Option | Default | Meaning |
| --- | --- | --- |
| `--port` | `8080` | port to listen on |
| `--title` | folder name | title of the feed |
| `--limit` | `100` | newest episodes in the feed |

## Contributing

1. Fork the repository and create a branch.
2. Run `make test`. All unit tests must pass.
3. Open a pull request that says what changes and why.

## License

MIT
