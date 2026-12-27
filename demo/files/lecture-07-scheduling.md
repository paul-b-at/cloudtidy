# Operating Systems: Lecture 7, CPU scheduling

Nethermoor University, winter term 2026/27 (10 Nov 2026)

## Goals of a scheduler

- **Throughput**: finished processes per second
- **Turnaround time**: from submission to completion
- **Response time**: from a key press to the first reaction
- Fairness, no starvation

## Algorithms from the lecture

| Policy | Preemptive | Problem |
| --- | --- | --- |
| First come, first served | no | convoy effect: short jobs wait behind a long one |
| Shortest job first | no | optimal average waiting time, but the length is unknown |
| Round robin | yes | the time slice: too short = overhead, too long = FCFS |
| Multi-level feedback queue | yes | many parameters, can be gamed |

## Example from the board

Bursts P1 = 24 ms, P2 = 3 ms, P3 = 3 ms, all arrive at t = 0.

- FCFS in the order P1, P2, P3: waiting times 0, 24, 27, average **17 ms**
- in the order P2, P3, P1: 0, 3, 6, average **3 ms**

## Exam hints

1. Be able to draw a Gantt chart for round robin with q = 4.
2. Explain priority inversion and priority inheritance.
3. Read chapter 7 before the tutorial on Friday.
