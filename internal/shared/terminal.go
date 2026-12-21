package shared

// TerminalInput binds an optional project task to the shell for its lifetime.
// Checkout accepts a work item ID only. It never contains a directory path.
type TerminalInput struct {
	ID       string `json:"id,omitempty"`
	Checkout string `json:"checkout,omitempty"`
	Input    string `json:"input,omitempty"`
	Offset   int64  `json:"offset,omitempty"`
	Cols     uint16 `json:"cols,omitempty"`
	Rows     uint16 `json:"rows,omitempty"`
}
