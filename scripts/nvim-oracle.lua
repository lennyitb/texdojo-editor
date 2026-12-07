-- Runs vim test cases in real neovim and writes the results.
-- nvim --headless --clean -u NONE -i NONE -n -l scripts/nvim-oracle.lua cases.json out.json
local infile, outfile = arg[1], arg[2]
local f = assert(io.open(infile, "r"))
local cases = vim.json.decode(f:read("*a"))
f:close()

local results = {}
for _, c in ipairs(cases) do
  vim.cmd("enew!")
  local buf = vim.api.nvim_get_current_buf()
  vim.bo[buf].bufhidden = "wipe"
  vim.bo[buf].undolevels = -1
  vim.api.nvim_buf_set_lines(buf, 0, -1, false, c.lines)
  vim.bo[buf].undolevels = 1000
  vim.bo[buf].modified = false
  vim.cmd("set sw=2 et ts=8 noic noscs tw=0")
  for _, r in ipairs({ '"', "0", "1", "2", "-", "a", "b", "q" }) do
    vim.fn.setreg(r, "")
  end
  vim.cmd("delmarks!")
  vim.cmd("nohlsearch")
  vim.fn.setreg("/", "")
  if c.setup and c.setup ~= "" then
    vim.cmd(c.setup)
  end
  vim.api.nvim_win_set_cursor(0, { c.cursor[1] + 1, c.cursor[2] })
  local ok, err = pcall(function()
    local raw = c.keys:gsub("<lt>", "\1LT\1")
    local keys = vim.api.nvim_replace_termcodes(raw, true, false, true):gsub("\1LT\1", "<")
    vim.api.nvim_feedkeys(keys, "xt", false)
  end)
  local mode = vim.api.nvim_get_mode().mode
  if mode ~= "n" then
    vim.api.nvim_feedkeys(vim.api.nvim_replace_termcodes("<Esc>", true, false, true), "xt", false)
  end
  local cur = vim.api.nvim_win_get_cursor(0)
  table.insert(results, {
    id = c.id,
    lines = vim.api.nvim_buf_get_lines(buf, 0, -1, false),
    cursor = { cur[1] - 1, cur[2] },
    mode = mode,
    reg = vim.fn.getreg('"'),
    regtype = vim.fn.getregtype('"'),
    err = ok and vim.NIL or tostring(err),
  })
end

local o = assert(io.open(outfile, "w"))
o:write(vim.json.encode(results))
o:close()
vim.cmd("qa!")
