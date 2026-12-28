package protocol

import "regexp"

const MatrixPath = "/internal/assistant/v1/matrix"

var matrixUser = regexp.MustCompile(`^@[a-z0-9._=/+-]+:[a-zA-Z0-9.\[\]:-]+$`)

func ValidMatrixUser(user string) bool {
	return len(user) <= 255 && matrixUser.MatchString(user)
}

// MatrixRequest has no Harbormaster identity field. Only a live account link
// can resolve a sender and room to an actor.
type MatrixRequest struct {
	Filter   string `json:"filter,omitempty"`
	ReplyTo  string `json:"reply_to,omitempty"`
	Title    string `json:"title,omitempty"`
	Event    string `json:"event,omitempty"`
	Project  string `json:"project,omitempty"`
	Number   int    `json:"number,omitempty"`
	Revision int64  `json:"revision"`
	Bot      string `json:"bot"`
	Sender   string `json:"sender"`
	Room     string `json:"room"`
	Command  string `json:"command"`
	Code     string `json:"code,omitempty"`
	Binding  string `json:"binding,omitempty"`
}

type MatrixTask struct {
	ProjectID   string `json:"project_id,omitempty"`
	Project     string `json:"project"`
	Number      int    `json:"number,omitempty"`
	Title       string `json:"title"`
	Description string `json:"description,omitempty"`
	Stage       string `json:"stage"`
	State       string `json:"state"`
}

type MatrixTicket struct {
	Status      string `json:"status"`
	Project     string `json:"project,omitempty"`
	ProjectID   string `json:"project_id,omitempty"`
	Title       string `json:"title,omitempty"`
	Description string `json:"description,omitempty"`
	Kind        string `json:"kind,omitempty"`
	Work        string `json:"work,omitempty"`
	Number      int    `json:"number,omitempty"`
}

type MatrixResponse struct {
	Ticket  *MatrixTicket `json:"ticket,omitempty"`
	Claim   string        `json:"claim,omitempty"`
	Tasks   []MatrixTask  `json:"tasks,omitempty"`
	Total   int           `json:"total,omitempty"`
	Binding string        `json:"binding,omitempty"`
	Items   []Action      `json:"items,omitempty"`
}

type Action struct {
	ID        string `json:"id"`
	ProjectID string `json:"project_id"`
	Project   string `json:"project"`
	Action    string `json:"action"`
	Title     string `json:"title"`
	Work      string `json:"work,omitempty"`
	Feature   string `json:"feature,omitempty"`
	Number    int    `json:"number,omitempty"`
	View      string `json:"view,omitempty"`
}

const MatrixConfigPath = MatrixPath + "/settings"

// MatrixConfig is sent only on the bot's private, authenticated connection.
type MatrixConfig struct {
	Resume     *MatrixRequest `json:"resume,omitempty"`
	Login      *MatrixLogin   `json:"login,omitempty"`
	Revision   int64          `json:"revision"`
	Homeserver string         `json:"homeserver,omitempty"`
	Bot        string         `json:"bot,omitempty"`
	Token      string         `json:"token,omitempty"`
}

type MatrixReport struct {
	Login    *MatrixLoginResult `json:"login,omitempty"`
	Revision int64              `json:"revision"`
	Status   string             `json:"status"`
}

// MatrixLogin is a single-use SSO exchange on the bot's existing private poll.
type MatrixLogin struct {
	ID         string `json:"id"`
	Homeserver string `json:"homeserver"`
	Bot        string `json:"bot"`
	LoginToken string `json:"login_token"`
}

type MatrixLoginResult struct {
	ID           string `json:"id"`
	Token        string `json:"token,omitempty"`
	WrongAccount bool   `json:"wrong_account,omitempty"`
}
