package matrix

import (
	"sync"
	"time"

	"agent-workbench/assistant/protocol"
	"maunium.net/go/mautrix/id"
)

// Keep one recent ticket reference per private conversation. No message
// content is retained. Follow-ups always reload the task under the original
// account binding and current access checks.
type taskReference struct {
	sender, project, binding string
	number                   int
	reply                    id.EventID
	expires                  time.Time
}

type recentTasks struct {
	mu    sync.Mutex
	rooms map[string]taskReference
}

func (c *recentTasks) remember(q protocol.MatrixRequest, result protocol.MatrixResponse, reply id.EventID, now time.Time) {
	c.mu.Lock()
	defer c.mu.Unlock()
	delete(c.rooms, q.Room)
	var ref taskReference
	if result.Total == 1 && len(result.Tasks) == 1 {
		ref.project, ref.number = result.Tasks[0].ProjectID, result.Tasks[0].Number
	} else if t := result.Ticket; t != nil && t.Status == "created" {
		ref.project, ref.number = t.ProjectID, t.Number
	}
	if ref.project == "" || ref.number == 0 || result.Binding == "" {
		return
	}
	if c.rooms == nil {
		c.rooms = make(map[string]taskReference)
	}
	if len(c.rooms) >= 256 {
		for room, old := range c.rooms {
			if !now.Before(old.expires) {
				delete(c.rooms, room)
			}
		}
		if len(c.rooms) >= 256 {
			return
		}
	}
	ref.sender, ref.binding, ref.reply, ref.expires = q.Sender, result.Binding, reply, now.Add(10*time.Minute)
	c.rooms[q.Room] = ref
}

func (c *recentTasks) resolve(q *protocol.MatrixRequest, now time.Time) {
	c.mu.Lock()
	defer c.mu.Unlock()
	ref, ok := c.rooms[q.Room]
	if !ok || !now.Before(ref.expires) || ref.sender != q.Sender || q.ReplyTo != "" && q.ReplyTo != string(ref.reply) {
		q.Command = "which_task"
		return
	}
	q.Command, q.Project, q.Number, q.Binding = "tasks", ref.project, ref.number, ref.binding
}
