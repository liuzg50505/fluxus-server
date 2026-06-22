import { GridFSManager } from "../../database/gridfs_manager";
import { ValueInjector } from "./ValueInjector";

export class GridFSInjector extends ValueInjector<GridFSManager> {
  constructor(gridFSManager: GridFSManager) {
    super(gridFSManager);
  }
}