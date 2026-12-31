import { Router } from "express"
import { relayToNode } from "../relay.js";
import { proxyAuthMiddleware as auth } from "../middleware/authMiddleware.js";


export const feedbackRouter: Router = Router()




feedbackRouter.post("/", auth, (req,res)=>{
    relayToNode(req, res, "/feedback")
});

feedbackRouter.post("/note", auth, (req,res)=>{
    relayToNode(req, res, "/feedback/note")
});

feedbackRouter.get("/", auth, (req,res)=>{
    relayToNode(req, res, "/feedback")
});

feedbackRouter.delete("/bulk", auth, (req, res) =>
    relayToNode(req, res, `/feedback/bulk?ids=${encodeURIComponent(req.query.ids as string)}`),
);

feedbackRouter.delete("/:id", auth, (req, res) =>
    relayToNode(
        req,
        res,
        `/feedback/${encodeURIComponent(req.params.id as string)}`,
    ),
);
