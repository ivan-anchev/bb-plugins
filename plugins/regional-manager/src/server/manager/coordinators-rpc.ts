import type { PluginRpcHandlers } from "@get-bb/plugin-sdk";
import type { publishedContract } from "../../contract.ts";
import type { AvatarArt } from "../../model/profile/avatar-art.ts";
import { pictureOf } from "../../model/profile/roster/picture.ts";
import type { Store } from "../store/store.ts";

type Deps = { store: Pick<Store, "listed" | "notStarted">; avatarArt(): Promise<AvatarArt> };

export function coordinatorsHandler({ store, avatarArt }: Deps): PluginRpcHandlers<Pick<typeof publishedContract, "coordinators">> {
  async function pictured(size: number) {
    const drawsRobots = (await avatarArt()) === "roster";
    return drawsRobots ? store.listed().map((coordinator) => ({ ...coordinator, picture: pictureOf(coordinator.avatar, size) })) : store.listed();
  }

  return {
    coordinators: async ({ pictureSize }) => ({
      coordinators: pictureSize === undefined ? store.listed() : await pictured(pictureSize),
      notStarted: store.notStarted(),
    }),
  };
}
