'use strict';
// Snapshot of the committed native reports and source bytes; unit tests never read host fixtures.
module.exports = {
  "reports": {
    "full": {
      "schema": "clouseau-go-outcomes",
      "version": 1,
      "go_version": "go1.27.3",
      "module": "example.com/outcomes",
      "builds": [
        {
          "goos": "darwin",
          "goarch": "arm64",
          "tags": []
        },
        {
          "goos": "windows",
          "goarch": "amd64",
          "tags": []
        }
      ],
      "files": [
        {
          "path": "decide.go",
          "sha256": "aab5fe490a0cd68e9a5f15fc0b650049416864fb0fd29bce8eaeeb0bc3564cad",
          "lines": 126,
          "status": "measured",
          "statements": [
            {
              "line": 5,
              "hits": 1
            },
            {
              "line": 10,
              "hits": 1
            },
            {
              "line": 6,
              "hits": 1
            },
            {
              "line": 8,
              "hits": 1
            },
            {
              "line": 14,
              "hits": 1
            },
            {
              "line": 17,
              "hits": 1
            },
            {
              "line": 20,
              "hits": 1
            },
            {
              "line": 18,
              "hits": 1
            },
            {
              "line": 26,
              "hits": 1
            },
            {
              "line": 30,
              "hits": 1
            },
            {
              "line": 36,
              "hits": 1
            },
            {
              "line": 32,
              "hits": 1
            },
            {
              "line": 34,
              "hits": 1
            },
            {
              "line": 41,
              "hits": 1
            },
            {
              "line": 47,
              "hits": 1
            },
            {
              "line": 43,
              "hits": 1
            },
            {
              "line": 45,
              "hits": 1
            },
            {
              "line": 52,
              "hits": 1
            },
            {
              "line": 54,
              "hits": 1
            },
            {
              "line": 56,
              "hits": 1
            },
            {
              "line": 62,
              "hits": 1
            },
            {
              "line": 63,
              "hits": 1
            },
            {
              "line": 66,
              "hits": 1
            },
            {
              "line": 64,
              "hits": 1
            },
            {
              "line": 71,
              "hits": 1
            },
            {
              "line": 72,
              "hits": 1
            },
            {
              "line": 75,
              "hits": 1
            },
            {
              "line": 73,
              "hits": 1
            },
            {
              "line": 80,
              "hits": 1
            },
            {
              "line": 81,
              "hits": 1
            },
            {
              "line": 90,
              "hits": 1
            },
            {
              "line": 83,
              "hits": 1
            },
            {
              "line": 84,
              "hits": 1
            },
            {
              "line": 87,
              "hits": 1
            },
            {
              "line": 85,
              "hits": 1
            },
            {
              "line": 95,
              "hits": 1
            },
            {
              "line": 101,
              "hits": 1
            },
            {
              "line": 96,
              "hits": 1
            },
            {
              "line": 98,
              "hits": 1
            },
            {
              "line": 103,
              "hits": 1
            },
            {
              "line": 105,
              "hits": 1
            },
            {
              "line": 111,
              "hits": 1
            },
            {
              "line": 112,
              "hits": 1
            },
            {
              "line": 113,
              "hits": 1
            },
            {
              "line": 114,
              "hits": 0
            },
            {
              "line": 115,
              "hits": 0
            },
            {
              "line": 111,
              "hits": 1
            },
            {
              "line": 118,
              "hits": 1
            },
            {
              "line": 122,
              "hits": 1
            },
            {
              "line": 125,
              "hits": 1
            },
            {
              "line": 123,
              "hits": 1
            }
          ],
          "outcomes": [
            {
              "line": 5,
              "construct": "if",
              "group": "5:2",
              "outcome": "true",
              "hits": 1
            },
            {
              "line": 5,
              "construct": "if",
              "group": "5:2",
              "outcome": "false",
              "hits": 1
            },
            {
              "line": 7,
              "construct": "if",
              "group": "7:9",
              "outcome": "true",
              "hits": 1
            },
            {
              "line": 7,
              "construct": "if",
              "group": "7:9",
              "outcome": "false",
              "hits": 1
            },
            {
              "line": 14,
              "construct": "operand",
              "group": "14:36",
              "outcome": "true",
              "hits": 1
            },
            {
              "line": 14,
              "construct": "operand",
              "group": "14:36",
              "outcome": "false",
              "hits": 1
            },
            {
              "line": 14,
              "construct": "operand",
              "group": "14:41",
              "outcome": "true",
              "hits": 1
            },
            {
              "line": 14,
              "construct": "operand",
              "group": "14:41",
              "outcome": "false",
              "hits": 1
            },
            {
              "line": 17,
              "construct": "if",
              "group": "17:2",
              "outcome": "true",
              "hits": 1
            },
            {
              "line": 17,
              "construct": "if",
              "group": "17:2",
              "outcome": "false",
              "hits": 1
            },
            {
              "line": 17,
              "construct": "operand",
              "group": "17:5",
              "outcome": "true",
              "hits": 1
            },
            {
              "line": 17,
              "construct": "operand",
              "group": "17:5",
              "outcome": "false",
              "hits": 1
            },
            {
              "line": 17,
              "construct": "operand",
              "group": "17:10",
              "outcome": "true",
              "hits": 1
            },
            {
              "line": 17,
              "construct": "operand",
              "group": "17:10",
              "outcome": "false",
              "hits": 1
            },
            {
              "line": 26,
              "construct": "operand",
              "group": "26:40",
              "outcome": "true",
              "hits": 1
            },
            {
              "line": 26,
              "construct": "operand",
              "group": "26:40",
              "outcome": "false",
              "hits": 1
            },
            {
              "line": 26,
              "construct": "operand",
              "group": "26:45",
              "outcome": "true",
              "hits": 1
            },
            {
              "line": 26,
              "construct": "operand",
              "group": "26:45",
              "outcome": "false",
              "hits": 1
            },
            {
              "line": 31,
              "construct": "switch",
              "group": "30:9",
              "outcome": "case@31:2",
              "hits": 1
            },
            {
              "line": 33,
              "construct": "switch",
              "group": "30:9",
              "outcome": "case@33:2",
              "hits": 1
            },
            {
              "line": 30,
              "construct": "switch",
              "group": "30:9",
              "outcome": "no-match",
              "hits": 1
            },
            {
              "line": 42,
              "construct": "typeswitch",
              "group": "41:18",
              "outcome": "case@42:2",
              "hits": 1
            },
            {
              "line": 44,
              "construct": "typeswitch",
              "group": "41:18",
              "outcome": "case@44:2",
              "hits": 1
            },
            {
              "line": 41,
              "construct": "typeswitch",
              "group": "41:18",
              "outcome": "no-match",
              "hits": 1
            },
            {
              "line": 53,
              "construct": "switch",
              "group": "52:11",
              "outcome": "case@53:2",
              "hits": 1
            },
            {
              "line": 55,
              "construct": "switch",
              "group": "52:11",
              "outcome": "default",
              "hits": 1
            },
            {
              "line": 63,
              "construct": "range",
              "group": "63:2",
              "outcome": "enter",
              "hits": 1
            },
            {
              "line": 63,
              "construct": "range",
              "group": "63:2",
              "outcome": "zero-entry",
              "hits": 1
            },
            {
              "line": 72,
              "construct": "for",
              "group": "72:2",
              "outcome": "zero-entry",
              "hits": 1
            },
            {
              "line": 72,
              "construct": "for",
              "group": "72:2",
              "outcome": "true",
              "hits": 1
            },
            {
              "line": 72,
              "construct": "for",
              "group": "72:2",
              "outcome": "false",
              "hits": 1
            },
            {
              "line": 82,
              "construct": "range",
              "group": "82:2",
              "outcome": "enter",
              "hits": 1
            },
            {
              "line": 82,
              "construct": "range",
              "group": "82:2",
              "outcome": "zero-entry",
              "hits": 1
            },
            {
              "line": 83,
              "construct": "range",
              "group": "83:3",
              "outcome": "enter",
              "hits": 1
            },
            {
              "line": 83,
              "construct": "range",
              "group": "83:3",
              "outcome": "zero-entry",
              "hits": 1
            },
            {
              "line": 84,
              "construct": "if",
              "group": "84:4",
              "outcome": "true",
              "hits": 1
            },
            {
              "line": 84,
              "construct": "if",
              "group": "84:4",
              "outcome": "false",
              "hits": 1
            },
            {
              "line": 95,
              "construct": "if",
              "group": "95:2",
              "outcome": "true",
              "hits": 1
            },
            {
              "line": 95,
              "construct": "if",
              "group": "95:2",
              "outcome": "false",
              "hits": 1
            },
            {
              "line": 97,
              "construct": "select",
              "group": "96:10",
              "outcome": "case@97:3",
              "hits": 1
            },
            {
              "line": 102,
              "construct": "select",
              "group": "101:9",
              "outcome": "case@102:2",
              "hits": 1
            },
            {
              "line": 104,
              "construct": "select",
              "group": "101:9",
              "outcome": "default",
              "hits": 1
            },
            {
              "line": 122,
              "construct": "if",
              "group": "122:2",
              "outcome": "true",
              "hits": 1
            },
            {
              "line": 122,
              "construct": "if",
              "group": "122:2",
              "outcome": "false",
              "hits": 1
            }
          ]
        },
        {
          "path": "platform_windows.go",
          "sha256": "4b9ebf03e57bdca506dfe90ef0296fdaea6648a272922e24bf0d1dee54f57455",
          "lines": 6,
          "status": "measured",
          "statements": [
            {
              "line": 6,
              "hits": 0
            }
          ],
          "outcomes": []
        },
        {
          "path": "unloaded/unloaded.go",
          "sha256": "3cd64f0e350bc809a1e0ed2d5c540c873c15290674e4d164889f663969e55d49",
          "lines": 9,
          "status": "measured",
          "statements": [
            {
              "line": 5,
              "hits": 0
            },
            {
              "line": 8,
              "hits": 0
            },
            {
              "line": 6,
              "hits": 0
            }
          ],
          "outcomes": [
            {
              "line": 5,
              "construct": "if",
              "group": "5:2",
              "outcome": "true",
              "hits": 0
            },
            {
              "line": 5,
              "construct": "if",
              "group": "5:2",
              "outcome": "false",
              "hits": 0
            }
          ]
        }
      ]
    },
    "partial": {
      "schema": "clouseau-go-outcomes",
      "version": 1,
      "go_version": "go1.27.3",
      "module": "example.com/outcomes",
      "builds": [
        {
          "goos": "darwin",
          "goarch": "arm64",
          "tags": []
        },
        {
          "goos": "windows",
          "goarch": "amd64",
          "tags": []
        }
      ],
      "files": [
        {
          "path": "decide.go",
          "sha256": "aab5fe490a0cd68e9a5f15fc0b650049416864fb0fd29bce8eaeeb0bc3564cad",
          "lines": 126,
          "status": "measured",
          "statements": [
            {
              "line": 5,
              "hits": 1
            },
            {
              "line": 10,
              "hits": 0
            },
            {
              "line": 6,
              "hits": 1
            },
            {
              "line": 8,
              "hits": 0
            },
            {
              "line": 14,
              "hits": 1
            },
            {
              "line": 17,
              "hits": 0
            },
            {
              "line": 20,
              "hits": 0
            },
            {
              "line": 18,
              "hits": 0
            },
            {
              "line": 26,
              "hits": 0
            },
            {
              "line": 30,
              "hits": 0
            },
            {
              "line": 36,
              "hits": 0
            },
            {
              "line": 32,
              "hits": 0
            },
            {
              "line": 34,
              "hits": 0
            },
            {
              "line": 41,
              "hits": 0
            },
            {
              "line": 47,
              "hits": 0
            },
            {
              "line": 43,
              "hits": 0
            },
            {
              "line": 45,
              "hits": 0
            },
            {
              "line": 52,
              "hits": 0
            },
            {
              "line": 54,
              "hits": 0
            },
            {
              "line": 56,
              "hits": 0
            },
            {
              "line": 62,
              "hits": 0
            },
            {
              "line": 63,
              "hits": 0
            },
            {
              "line": 66,
              "hits": 0
            },
            {
              "line": 64,
              "hits": 0
            },
            {
              "line": 71,
              "hits": 0
            },
            {
              "line": 72,
              "hits": 0
            },
            {
              "line": 75,
              "hits": 0
            },
            {
              "line": 73,
              "hits": 0
            },
            {
              "line": 80,
              "hits": 0
            },
            {
              "line": 81,
              "hits": 0
            },
            {
              "line": 90,
              "hits": 0
            },
            {
              "line": 83,
              "hits": 0
            },
            {
              "line": 84,
              "hits": 0
            },
            {
              "line": 87,
              "hits": 0
            },
            {
              "line": 85,
              "hits": 0
            },
            {
              "line": 95,
              "hits": 0
            },
            {
              "line": 101,
              "hits": 0
            },
            {
              "line": 96,
              "hits": 0
            },
            {
              "line": 98,
              "hits": 0
            },
            {
              "line": 103,
              "hits": 0
            },
            {
              "line": 105,
              "hits": 0
            },
            {
              "line": 111,
              "hits": 1
            },
            {
              "line": 112,
              "hits": 1
            },
            {
              "line": 113,
              "hits": 1
            },
            {
              "line": 114,
              "hits": 0
            },
            {
              "line": 115,
              "hits": 0
            },
            {
              "line": 111,
              "hits": 1
            },
            {
              "line": 118,
              "hits": 1
            },
            {
              "line": 122,
              "hits": 0
            },
            {
              "line": 125,
              "hits": 0
            },
            {
              "line": 123,
              "hits": 0
            }
          ],
          "outcomes": [
            {
              "line": 5,
              "construct": "if",
              "group": "5:2",
              "outcome": "true",
              "hits": 1
            },
            {
              "line": 5,
              "construct": "if",
              "group": "5:2",
              "outcome": "false",
              "hits": 0
            },
            {
              "line": 7,
              "construct": "if",
              "group": "7:9",
              "outcome": "true",
              "hits": 0
            },
            {
              "line": 7,
              "construct": "if",
              "group": "7:9",
              "outcome": "false",
              "hits": 0
            },
            {
              "line": 14,
              "construct": "operand",
              "group": "14:36",
              "outcome": "true",
              "hits": 0
            },
            {
              "line": 14,
              "construct": "operand",
              "group": "14:36",
              "outcome": "false",
              "hits": 1
            },
            {
              "line": 14,
              "construct": "operand",
              "group": "14:41",
              "outcome": "true",
              "hits": 0
            },
            {
              "line": 14,
              "construct": "operand",
              "group": "14:41",
              "outcome": "false",
              "hits": 0
            },
            {
              "line": 17,
              "construct": "if",
              "group": "17:2",
              "outcome": "true",
              "hits": 0
            },
            {
              "line": 17,
              "construct": "if",
              "group": "17:2",
              "outcome": "false",
              "hits": 0
            },
            {
              "line": 17,
              "construct": "operand",
              "group": "17:5",
              "outcome": "true",
              "hits": 0
            },
            {
              "line": 17,
              "construct": "operand",
              "group": "17:5",
              "outcome": "false",
              "hits": 0
            },
            {
              "line": 17,
              "construct": "operand",
              "group": "17:10",
              "outcome": "true",
              "hits": 0
            },
            {
              "line": 17,
              "construct": "operand",
              "group": "17:10",
              "outcome": "false",
              "hits": 0
            },
            {
              "line": 26,
              "construct": "operand",
              "group": "26:40",
              "outcome": "true",
              "hits": 0
            },
            {
              "line": 26,
              "construct": "operand",
              "group": "26:40",
              "outcome": "false",
              "hits": 0
            },
            {
              "line": 26,
              "construct": "operand",
              "group": "26:45",
              "outcome": "true",
              "hits": 0
            },
            {
              "line": 26,
              "construct": "operand",
              "group": "26:45",
              "outcome": "false",
              "hits": 0
            },
            {
              "line": 31,
              "construct": "switch",
              "group": "30:9",
              "outcome": "case@31:2",
              "hits": 0
            },
            {
              "line": 33,
              "construct": "switch",
              "group": "30:9",
              "outcome": "case@33:2",
              "hits": 0
            },
            {
              "line": 30,
              "construct": "switch",
              "group": "30:9",
              "outcome": "no-match",
              "hits": 0
            },
            {
              "line": 42,
              "construct": "typeswitch",
              "group": "41:18",
              "outcome": "case@42:2",
              "hits": 0
            },
            {
              "line": 44,
              "construct": "typeswitch",
              "group": "41:18",
              "outcome": "case@44:2",
              "hits": 0
            },
            {
              "line": 41,
              "construct": "typeswitch",
              "group": "41:18",
              "outcome": "no-match",
              "hits": 0
            },
            {
              "line": 53,
              "construct": "switch",
              "group": "52:11",
              "outcome": "case@53:2",
              "hits": 0
            },
            {
              "line": 55,
              "construct": "switch",
              "group": "52:11",
              "outcome": "default",
              "hits": 0
            },
            {
              "line": 63,
              "construct": "range",
              "group": "63:2",
              "outcome": "enter",
              "hits": 0
            },
            {
              "line": 63,
              "construct": "range",
              "group": "63:2",
              "outcome": "zero-entry",
              "hits": 0
            },
            {
              "line": 72,
              "construct": "for",
              "group": "72:2",
              "outcome": "zero-entry",
              "hits": 0
            },
            {
              "line": 72,
              "construct": "for",
              "group": "72:2",
              "outcome": "true",
              "hits": 0
            },
            {
              "line": 72,
              "construct": "for",
              "group": "72:2",
              "outcome": "false",
              "hits": 0
            },
            {
              "line": 82,
              "construct": "range",
              "group": "82:2",
              "outcome": "enter",
              "hits": 0
            },
            {
              "line": 82,
              "construct": "range",
              "group": "82:2",
              "outcome": "zero-entry",
              "hits": 0
            },
            {
              "line": 83,
              "construct": "range",
              "group": "83:3",
              "outcome": "enter",
              "hits": 0
            },
            {
              "line": 83,
              "construct": "range",
              "group": "83:3",
              "outcome": "zero-entry",
              "hits": 0
            },
            {
              "line": 84,
              "construct": "if",
              "group": "84:4",
              "outcome": "true",
              "hits": 0
            },
            {
              "line": 84,
              "construct": "if",
              "group": "84:4",
              "outcome": "false",
              "hits": 0
            },
            {
              "line": 95,
              "construct": "if",
              "group": "95:2",
              "outcome": "true",
              "hits": 0
            },
            {
              "line": 95,
              "construct": "if",
              "group": "95:2",
              "outcome": "false",
              "hits": 0
            },
            {
              "line": 97,
              "construct": "select",
              "group": "96:10",
              "outcome": "case@97:3",
              "hits": 0
            },
            {
              "line": 102,
              "construct": "select",
              "group": "101:9",
              "outcome": "case@102:2",
              "hits": 0
            },
            {
              "line": 104,
              "construct": "select",
              "group": "101:9",
              "outcome": "default",
              "hits": 0
            },
            {
              "line": 122,
              "construct": "if",
              "group": "122:2",
              "outcome": "true",
              "hits": 0
            },
            {
              "line": 122,
              "construct": "if",
              "group": "122:2",
              "outcome": "false",
              "hits": 0
            }
          ]
        },
        {
          "path": "platform_windows.go",
          "sha256": "4b9ebf03e57bdca506dfe90ef0296fdaea6648a272922e24bf0d1dee54f57455",
          "lines": 6,
          "status": "measured",
          "statements": [
            {
              "line": 6,
              "hits": 0
            }
          ],
          "outcomes": []
        },
        {
          "path": "unloaded/unloaded.go",
          "sha256": "3cd64f0e350bc809a1e0ed2d5c540c873c15290674e4d164889f663969e55d49",
          "lines": 9,
          "status": "measured",
          "statements": [
            {
              "line": 5,
              "hits": 0
            },
            {
              "line": 8,
              "hits": 0
            },
            {
              "line": 6,
              "hits": 0
            }
          ],
          "outcomes": [
            {
              "line": 5,
              "construct": "if",
              "group": "5:2",
              "outcome": "true",
              "hits": 0
            },
            {
              "line": 5,
              "construct": "if",
              "group": "5:2",
              "outcome": "false",
              "hits": 0
            }
          ]
        }
      ]
    },
    "host-only": {
      "schema": "clouseau-go-outcomes",
      "version": 1,
      "go_version": "go1.27.3",
      "module": "example.com/outcomes",
      "builds": [
        {
          "goos": "darwin",
          "goarch": "arm64",
          "tags": []
        }
      ],
      "files": [
        {
          "path": "decide.go",
          "sha256": "aab5fe490a0cd68e9a5f15fc0b650049416864fb0fd29bce8eaeeb0bc3564cad",
          "lines": 126,
          "status": "measured",
          "statements": [
            {
              "line": 5,
              "hits": 1
            },
            {
              "line": 10,
              "hits": 1
            },
            {
              "line": 6,
              "hits": 1
            },
            {
              "line": 8,
              "hits": 1
            },
            {
              "line": 14,
              "hits": 1
            },
            {
              "line": 17,
              "hits": 1
            },
            {
              "line": 20,
              "hits": 1
            },
            {
              "line": 18,
              "hits": 1
            },
            {
              "line": 26,
              "hits": 1
            },
            {
              "line": 30,
              "hits": 1
            },
            {
              "line": 36,
              "hits": 1
            },
            {
              "line": 32,
              "hits": 1
            },
            {
              "line": 34,
              "hits": 1
            },
            {
              "line": 41,
              "hits": 1
            },
            {
              "line": 47,
              "hits": 1
            },
            {
              "line": 43,
              "hits": 1
            },
            {
              "line": 45,
              "hits": 1
            },
            {
              "line": 52,
              "hits": 1
            },
            {
              "line": 54,
              "hits": 1
            },
            {
              "line": 56,
              "hits": 1
            },
            {
              "line": 62,
              "hits": 1
            },
            {
              "line": 63,
              "hits": 1
            },
            {
              "line": 66,
              "hits": 1
            },
            {
              "line": 64,
              "hits": 1
            },
            {
              "line": 71,
              "hits": 1
            },
            {
              "line": 72,
              "hits": 1
            },
            {
              "line": 75,
              "hits": 1
            },
            {
              "line": 73,
              "hits": 1
            },
            {
              "line": 80,
              "hits": 1
            },
            {
              "line": 81,
              "hits": 1
            },
            {
              "line": 90,
              "hits": 1
            },
            {
              "line": 83,
              "hits": 1
            },
            {
              "line": 84,
              "hits": 1
            },
            {
              "line": 87,
              "hits": 1
            },
            {
              "line": 85,
              "hits": 1
            },
            {
              "line": 95,
              "hits": 1
            },
            {
              "line": 101,
              "hits": 1
            },
            {
              "line": 96,
              "hits": 1
            },
            {
              "line": 98,
              "hits": 1
            },
            {
              "line": 103,
              "hits": 1
            },
            {
              "line": 105,
              "hits": 1
            },
            {
              "line": 111,
              "hits": 1
            },
            {
              "line": 112,
              "hits": 1
            },
            {
              "line": 113,
              "hits": 1
            },
            {
              "line": 114,
              "hits": 0
            },
            {
              "line": 115,
              "hits": 0
            },
            {
              "line": 111,
              "hits": 1
            },
            {
              "line": 118,
              "hits": 1
            },
            {
              "line": 122,
              "hits": 1
            },
            {
              "line": 125,
              "hits": 1
            },
            {
              "line": 123,
              "hits": 1
            }
          ],
          "outcomes": [
            {
              "line": 5,
              "construct": "if",
              "group": "5:2",
              "outcome": "true",
              "hits": 1
            },
            {
              "line": 5,
              "construct": "if",
              "group": "5:2",
              "outcome": "false",
              "hits": 1
            },
            {
              "line": 7,
              "construct": "if",
              "group": "7:9",
              "outcome": "true",
              "hits": 1
            },
            {
              "line": 7,
              "construct": "if",
              "group": "7:9",
              "outcome": "false",
              "hits": 1
            },
            {
              "line": 14,
              "construct": "operand",
              "group": "14:36",
              "outcome": "true",
              "hits": 1
            },
            {
              "line": 14,
              "construct": "operand",
              "group": "14:36",
              "outcome": "false",
              "hits": 1
            },
            {
              "line": 14,
              "construct": "operand",
              "group": "14:41",
              "outcome": "true",
              "hits": 1
            },
            {
              "line": 14,
              "construct": "operand",
              "group": "14:41",
              "outcome": "false",
              "hits": 1
            },
            {
              "line": 17,
              "construct": "if",
              "group": "17:2",
              "outcome": "true",
              "hits": 1
            },
            {
              "line": 17,
              "construct": "if",
              "group": "17:2",
              "outcome": "false",
              "hits": 1
            },
            {
              "line": 17,
              "construct": "operand",
              "group": "17:5",
              "outcome": "true",
              "hits": 1
            },
            {
              "line": 17,
              "construct": "operand",
              "group": "17:5",
              "outcome": "false",
              "hits": 1
            },
            {
              "line": 17,
              "construct": "operand",
              "group": "17:10",
              "outcome": "true",
              "hits": 1
            },
            {
              "line": 17,
              "construct": "operand",
              "group": "17:10",
              "outcome": "false",
              "hits": 1
            },
            {
              "line": 26,
              "construct": "operand",
              "group": "26:40",
              "outcome": "true",
              "hits": 1
            },
            {
              "line": 26,
              "construct": "operand",
              "group": "26:40",
              "outcome": "false",
              "hits": 1
            },
            {
              "line": 26,
              "construct": "operand",
              "group": "26:45",
              "outcome": "true",
              "hits": 1
            },
            {
              "line": 26,
              "construct": "operand",
              "group": "26:45",
              "outcome": "false",
              "hits": 1
            },
            {
              "line": 31,
              "construct": "switch",
              "group": "30:9",
              "outcome": "case@31:2",
              "hits": 1
            },
            {
              "line": 33,
              "construct": "switch",
              "group": "30:9",
              "outcome": "case@33:2",
              "hits": 1
            },
            {
              "line": 30,
              "construct": "switch",
              "group": "30:9",
              "outcome": "no-match",
              "hits": 1
            },
            {
              "line": 42,
              "construct": "typeswitch",
              "group": "41:18",
              "outcome": "case@42:2",
              "hits": 1
            },
            {
              "line": 44,
              "construct": "typeswitch",
              "group": "41:18",
              "outcome": "case@44:2",
              "hits": 1
            },
            {
              "line": 41,
              "construct": "typeswitch",
              "group": "41:18",
              "outcome": "no-match",
              "hits": 1
            },
            {
              "line": 53,
              "construct": "switch",
              "group": "52:11",
              "outcome": "case@53:2",
              "hits": 1
            },
            {
              "line": 55,
              "construct": "switch",
              "group": "52:11",
              "outcome": "default",
              "hits": 1
            },
            {
              "line": 63,
              "construct": "range",
              "group": "63:2",
              "outcome": "enter",
              "hits": 1
            },
            {
              "line": 63,
              "construct": "range",
              "group": "63:2",
              "outcome": "zero-entry",
              "hits": 1
            },
            {
              "line": 72,
              "construct": "for",
              "group": "72:2",
              "outcome": "zero-entry",
              "hits": 1
            },
            {
              "line": 72,
              "construct": "for",
              "group": "72:2",
              "outcome": "true",
              "hits": 1
            },
            {
              "line": 72,
              "construct": "for",
              "group": "72:2",
              "outcome": "false",
              "hits": 1
            },
            {
              "line": 82,
              "construct": "range",
              "group": "82:2",
              "outcome": "enter",
              "hits": 1
            },
            {
              "line": 82,
              "construct": "range",
              "group": "82:2",
              "outcome": "zero-entry",
              "hits": 1
            },
            {
              "line": 83,
              "construct": "range",
              "group": "83:3",
              "outcome": "enter",
              "hits": 1
            },
            {
              "line": 83,
              "construct": "range",
              "group": "83:3",
              "outcome": "zero-entry",
              "hits": 1
            },
            {
              "line": 84,
              "construct": "if",
              "group": "84:4",
              "outcome": "true",
              "hits": 1
            },
            {
              "line": 84,
              "construct": "if",
              "group": "84:4",
              "outcome": "false",
              "hits": 1
            },
            {
              "line": 95,
              "construct": "if",
              "group": "95:2",
              "outcome": "true",
              "hits": 1
            },
            {
              "line": 95,
              "construct": "if",
              "group": "95:2",
              "outcome": "false",
              "hits": 1
            },
            {
              "line": 97,
              "construct": "select",
              "group": "96:10",
              "outcome": "case@97:3",
              "hits": 1
            },
            {
              "line": 102,
              "construct": "select",
              "group": "101:9",
              "outcome": "case@102:2",
              "hits": 1
            },
            {
              "line": 104,
              "construct": "select",
              "group": "101:9",
              "outcome": "default",
              "hits": 1
            },
            {
              "line": 122,
              "construct": "if",
              "group": "122:2",
              "outcome": "true",
              "hits": 1
            },
            {
              "line": 122,
              "construct": "if",
              "group": "122:2",
              "outcome": "false",
              "hits": 1
            }
          ]
        },
        {
          "path": "platform_windows.go",
          "sha256": "4b9ebf03e57bdca506dfe90ef0296fdaea6648a272922e24bf0d1dee54f57455",
          "lines": 6,
          "status": "inactive",
          "reason": "excluded by build constraints for goos=darwin goarch=arm64 tags=[]",
          "statements": [],
          "outcomes": []
        },
        {
          "path": "unloaded/unloaded.go",
          "sha256": "3cd64f0e350bc809a1e0ed2d5c540c873c15290674e4d164889f663969e55d49",
          "lines": 9,
          "status": "measured",
          "statements": [
            {
              "line": 5,
              "hits": 0
            },
            {
              "line": 8,
              "hits": 0
            },
            {
              "line": 6,
              "hits": 0
            }
          ],
          "outcomes": [
            {
              "line": 5,
              "construct": "if",
              "group": "5:2",
              "outcome": "true",
              "hits": 0
            },
            {
              "line": 5,
              "construct": "if",
              "group": "5:2",
              "outcome": "false",
              "hits": 0
            }
          ]
        }
      ]
    }
  },
  "sources": {
    "decide.go": "package app\n\n// Sign has an if with no else: the false outcome is implicit.\nfunc Sign(n int) string {\n\tif n < 0 {\n\t\treturn \"negative\"\n\t} else if n == 0 {\n\t\treturn \"zero\"\n\t}\n\treturn \"positive\"\n}\n\n// Both and Either use short-circuit operands that are separate outcomes.\nfunc Both(a, b bool) bool { return a && b }\n\nfunc Either(a, b bool) bool {\n\tif a || b {\n\t\treturn true\n\t}\n\treturn false\n}\n\ntype Flag bool\n\n// On decides over a named boolean type.\nfunc (f Flag) On(g Flag) Flag { return f && g }\n\n// Grade is a switch without default: no match is an outcome.\nfunc Grade(n int) string {\n\tswitch {\n\tcase n >= 90:\n\t\treturn \"A\"\n\tcase n >= 80:\n\t\treturn \"B\"\n\t}\n\treturn \"?\"\n}\n\n// Kind is a type switch without default.\nfunc Kind(v any) string {\n\tswitch v.(type) {\n\tcase int:\n\t\treturn \"int\"\n\tcase string:\n\t\treturn \"string\"\n\t}\n\treturn \"other\"\n}\n\n// Named is a switch with an explicit default.\nfunc Named(n int) string {\n\tswitch n {\n\tcase 1:\n\t\treturn \"one\"\n\tdefault:\n\t\treturn \"many\"\n\t}\n}\n\n// Total ranges over a slice: an empty slice never enters the body.\nfunc Total(values []int) int {\n\tsum := 0\n\tfor _, value := range values {\n\t\tsum += value\n\t}\n\treturn sum\n}\n\n// Count is a conditional loop.\nfunc Count(limit int) int {\n\tsteps := 0\n\tfor steps < limit {\n\t\tsteps++\n\t}\n\treturn steps\n}\n\n// Skip uses a labeled loop with continue.\nfunc Skip(rows [][]int) int {\n\tkept := 0\nouter:\n\tfor _, row := range rows {\n\t\tfor _, value := range row {\n\t\t\tif value < 0 {\n\t\t\t\tcontinue outer\n\t\t\t}\n\t\t\tkept++\n\t\t}\n\t}\n\treturn kept\n}\n\n// Receive selects among channels, with and without default.\nfunc Receive(ready chan int, wait bool) int {\n\tif wait {\n\t\tselect {\n\t\tcase value := <-ready:\n\t\t\treturn value\n\t\t}\n\t}\n\tselect {\n\tcase value := <-ready:\n\t\treturn value\n\tdefault:\n\t\treturn -1\n\t}\n}\n\n// Recovered panics after the first assignment and recovers; the second assignment never runs.\nfunc Recovered() (result int) {\n\tdefer func() { _ = recover() }()\n\tresult = 1\n\texplode()\n\tresult = 2\n\treturn result\n}\n\nfunc explode() { panic(\"boom\") }\n\n// Early returns before its last statement.\nfunc Early(stop bool) int {\n\tif stop {\n\t\treturn 0\n\t}\n\treturn 1\n}\n",
    "decide_test.go": "package app\n\nimport \"testing\"\n\nfunc eq[T comparable](t *testing.T, got, want T) {\n\tt.Helper()\n\tif got != want {\n\t\tt.Fatalf(\"got %v want %v\", got, want)\n\t}\n}\n\nfunc TestSignNegative(t *testing.T) { eq(t, Sign(-1), \"negative\") }\nfunc TestSignZero(t *testing.T)     { eq(t, Sign(0), \"zero\") }\nfunc TestSignPositive(t *testing.T) { eq(t, Sign(1), \"positive\") }\n\nfunc TestBothFirstFalse(t *testing.T) { eq(t, Both(false, true), false) }\nfunc TestBothSecond(t *testing.T) {\n\teq(t, Both(true, true), true)\n\teq(t, Both(true, false), false)\n}\n\nfunc TestEitherFirstTrue(t *testing.T) { eq(t, Either(true, false), true) }\nfunc TestEitherSecond(t *testing.T) {\n\teq(t, Either(false, true), true)\n\teq(t, Either(false, false), false)\n}\n\nfunc TestFlag(t *testing.T) {\n\teq(t, Flag(true).On(true), Flag(true))\n\teq(t, Flag(false).On(true), Flag(false))\n\teq(t, Flag(true).On(false), Flag(false))\n}\n\nfunc TestGradeA(t *testing.T)       { eq(t, Grade(95), \"A\") }\nfunc TestGradeB(t *testing.T)       { eq(t, Grade(85), \"B\") }\nfunc TestGradeNoMatch(t *testing.T) { eq(t, Grade(10), \"?\") }\n\nfunc TestKindInt(t *testing.T)     { eq(t, Kind(1), \"int\") }\nfunc TestKindString(t *testing.T)  { eq(t, Kind(\"x\"), \"string\") }\nfunc TestKindNoMatch(t *testing.T) { eq(t, Kind(1.5), \"other\") }\n\nfunc TestNamedOne(t *testing.T)     { eq(t, Named(1), \"one\") }\nfunc TestNamedDefault(t *testing.T) { eq(t, Named(2), \"many\") }\n\nfunc TestTotalNonEmpty(t *testing.T) { eq(t, Total([]int{1, 2}), 3) }\nfunc TestTotalEmpty(t *testing.T)    { eq(t, Total(nil), 0) }\n\nfunc TestCountLoop(t *testing.T) { eq(t, Count(2), 2) }\nfunc TestCountZero(t *testing.T) { eq(t, Count(0), 0) }\n\nfunc TestSkip(t *testing.T) {\n\teq(t, Skip([][]int{{1, -1, 2}, {3}}), 2)\n\teq(t, Skip(nil), 0)\n\teq(t, Skip([][]int{{}}), 0)\n}\n\nfunc TestReceiveReady(t *testing.T) {\n\tready := make(chan int, 1)\n\tready <- 7\n\teq(t, Receive(ready, true), 7)\n\tready <- 8\n\teq(t, Receive(ready, false), 8)\n}\n\nfunc TestReceiveDefault(t *testing.T) { eq(t, Receive(make(chan int), false), -1) }\n\nfunc TestRecovered(t *testing.T) { eq(t, Recovered(), 1) }\n\nfunc TestEarlyStop(t *testing.T) { eq(t, Early(true), 0) }\nfunc TestEarlyRun(t *testing.T)  { eq(t, Early(false), 1) }\n",
    "go.mod": "module example.com/outcomes\n\ngo 1.21\n",
    "platform_windows.go": "//go:build windows\n\npackage app\n\n// Windows only exists in a windows build.\nfunc Windows() bool { return true }\n",
    "unloaded/unloaded.go": "// Package unloaded is imported by no test.\npackage unloaded\n\nfunc Unused(n int) int {\n\tif n > 0 {\n\t\treturn 1\n\t}\n\treturn 0\n}\n"
  }
};
