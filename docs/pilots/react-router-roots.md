# Previewing React Router app roots

The [React Router 8 examples at 60e61f6](https://github.com/remix-run/react-router-examples/tree/60e61f64cc96566f02361ccd0109d6c894f32324) create their browser routers at module scope. Both app roots read the preview frame URL before a wrapper can mount. Neither app matches that path, so both show a 404 that passes a pixel check.

In standalone mode, an explicit import replacement can ask `createMemoryRouter` to use the app's route definitions. Set `memoryRouter` to a local starting path such as `"/"`. Declare only `createBrowserRouter` in the replacement for `react-router` or `react-router-dom`. Other exports from that package remain available. Restart Element after changing imports.

**The app's route code runs.** This option keeps navigation in memory. Loaders and actions can still access storage or call services. The fixtures below substitute synthetic reads for the examples' storage helpers. We blocked external browser traffic and did not submit forms. For a single child route with no app handlers, use the [loader fixture](react-router-data.md) instead.

## Reproduce

Prepare the pinned projects and set `root` and `work` as in the [baseline](react-router.md#repeat-the-audit). Save each JSON file beside the `examples` directory. Run one preview at a time from the same shell.

```sh
cd "$work/examples/notes"
node "$root/bin/show-element.mjs" . --port 5289 --no-open --samples "$work/notes-root.json"
# Stop the first preview before starting the next.
cd "$work/examples/data-router"
node "$root/bin/show-element.mjs" . --port 5289 --no-open --samples "$work/data-root.json"
```

Open the default export of `src/app.jsx` or `src/app.tsx` in the directory. Without samples both showed **404 Not Found**. With samples both passed the following checks in Chromium, and the frame URL stayed unchanged during navigation.

### notes-root.json

The app displayed **Notes!**. Clicking **Pilot note** displayed **Read-only record**. Clicking **Create Note** opened a form and the Title field accepted **Test note**.

```json
{
  "imports": {
    "src/app.jsx": {
      "react-router": {
        "createBrowserRouter": {
          "$showElement": {
            "memoryRouter": "/"
          }
        }
      }
    },
    "src/routes/root.jsx": {
      "../notes": {
        "getNotes": {
          "$showElement": {
            "resolves": [
              {
                "id": "7",
                "title": "Pilot note"
              }
            ]
          }
        }
      }
    },
    "src/routes/note.jsx": {
      "../notes": {
        "getNote": {
          "$showElement": {
            "resolves": {
              "id": "7",
              "title": "Pilot note",
              "content": "Read-only record"
            }
          }
        },
        "deleteNote": {
          "$showElement": {
            "resolves": null
          }
        }
      }
    }
  }
}
```

### data-root.json

The app displayed **Home**. Clicking **Todos** and then **Pilot todo** opened the nested route with **id: 7** and **todo: Pilot todo**.

```json
{
  "imports": {
    "src/app.tsx": {
      "react-router": {
        "createBrowserRouter": {
          "$showElement": {
            "memoryRouter": "/"
          }
        }
      },
      "./todos": {
        "getTodos": {
          "$showElement": {
            "returns": {
              "7": "Pilot todo"
            }
          }
        },
        "addTodo": {
          "$showElement": {
            "returns": null
          }
        },
        "deleteTodo": {
          "$showElement": {
            "returns": null
          }
        }
      }
    }
  }
}
```

## Check all three projects

Merge the top-level `imports` from these two files with the corresponding `autoFill` and `presets` from [the child route fixtures](react-router-data.md). For example, with all four JSON files under `$work`, run these commands.

```sh
cd "$work"
for name in notes data; do
  node -e 'const n=process.argv[1]; console.log(JSON.stringify({...require("./"+n+".json"),...require("./"+n+"-root.json")}))' "$name" > "$name-combined.json"
done
```

Restart each server with the matching combined JSON file. For the basic example, run without samples. In Chromium we read each preview's text after its render marker and a further 1.1 seconds. All 5 notes exports, all 9 data-router exports and the single basic export showed the expected content. The file link and explicit default export for data-router open the same screen and count once. The deferred rejection and route boundary showed the expected synthetic errors. These results cover these pinned examples with fixtures. They do not verify mutation handlers, other React Router apps or production routing.
